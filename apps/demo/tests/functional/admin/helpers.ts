import app from '@adonisjs/core/services/app'
import { defineResource, type Azu } from '@mezielabs/azu'
import type { AzuConfig } from '@mezielabs/azu/types'
import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import type Category from '#models/category'
import User from '#models/user'

/**
 * A user with the given role and a unique email, so tests don't depend
 * on seeded data.
 */
export function createUser(role: User['role']) {
  return User.create({
    fullName: `${role} tester`,
    email: `${role}-${randomUUID().slice(0, 8)}@azu.test`,
    password: 'secret-password',
    role,
  })
}

/**
 * Inserts `count` draft products in one category, 400 rows per statement
 * (SQLite allows 500 terms in the compound SELECT knex builds), so a test
 * can reach the chunk size and the limit quickly.
 */
export async function insertProducts(category: Category, count: number, name = 'Bulk pot') {
  const now = DateTime.now().toFormat(db.connection().dialect.dateTimeFormat)
  const prefix = randomUUID().slice(0, 8).toUpperCase()
  for (let start = 0; start < count; start += 400) {
    const rows = Array.from({ length: Math.min(400, count - start) }, (_, offset) => ({
      category_id: category.id,
      name,
      sku: `B-${prefix}-${start + offset}`,
      price: '5.00',
      stock: 2,
      status: 'draft',
      is_featured: false,
      created_at: now,
      updated_at: now,
    }))
    await db.table('products').multiInsert(rows)
  }
}

/**
 * Sets `home` in the demo's config/azu.ts for one test (FR-22): `null`
 * for the welcome page.
 */
export function withHome(home: AzuConfig['home'], cleanup: (callback: () => void) => void) {
  const config = app.config.get<AzuConfig>('azu')
  const before = config.home
  config.home = home
  cleanup(() => {
    config.home = before
  })
}

/**
 * Mounts a screen for one test: a copy of the registry with it added,
 * put back afterwards, so it never reaches other tests' navigation
 */
export async function withScreen(
  name: string,
  screen: Parameters<Azu['registerScreen']>[1],
  cleanup: (callback: () => void) => void
) {
  const azu = await app.container.make('azu')
  const original = azu.screens
  const registry = new (original.constructor as new () => typeof original)()
  for (const entry of original.all()) registry.register(entry.name, entry.screen)
  registry.register(name, screen)
  Object.assign(azu, { screens: registry })
  cleanup(() => {
    Object.assign(azu, { screens: original })
  })
}

type AnyResource = ReturnType<Azu['resources']['all']>[number]

/** A fresh copy of a resource, with some options changed: typically to break it */
export function copyResource(resource: AnyResource, options: object = {}): AnyResource {
  return defineResource(resource.model, { ...resource.options, ...options } as never) as never
}

/**
 * Swaps resources for one test (#128): the demo's, each replaced by the
 * ones given under its name, put back afterwards. All are copies, so
 * nothing marks the demo's own as broken.
 */
export async function withResources(
  replacements: Record<string, AnyResource[]>,
  cleanup: (callback: () => void) => void,
  options: { hasDrive?: boolean } = {}
) {
  const azu = await app.container.make('azu')
  const original = azu.resources
  const { hasDrive = true } = options
  const Registry = original.constructor as new (options: {
    hasDrive: () => boolean
  }) => typeof original
  const registry = new Registry({ hasDrive: () => hasDrive })
  for (const resource of original.all()) {
    registry.register(...(replacements[resource.name] ?? [copyResource(resource)]))
  }
  Object.assign(azu, { resources: registry })
  cleanup(() => {
    Object.assign(azu, { resources: original })
  })
  return registry
}
