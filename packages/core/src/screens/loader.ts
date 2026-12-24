import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fsReadAll } from '@adonisjs/core/helpers'
import string from '@adonisjs/core/helpers/string'
import { humanize } from '../resources/labels.ts'
import { Screen } from './define_screen.ts'

/**
 * A screen's name from its file: `sales_report.ts` → `sales-report`.
 */
export function screenName(file: string): string {
  return string.dashCase(basename(file).replace(/\.(ts|js|mts|mjs)$/, ''))
}

/**
 * Imports every screen file in `directory` (FR-20). Each must export a
 * screen as its default. A missing directory means no screens. A file
 * that throws or exports something else becomes a screen that says so,
 * rather than an error that stops the app (#100).
 */
export async function loadScreens(
  directory: string
): Promise<{ name: string; screen: Screen<any> }[]> {
  const files = await fsReadAll(directory, {
    pathType: 'url',
    ignoreMissingRoot: true,
    filter: (file) => /\.(ts|js|mts|mjs)$/.test(file) && !/\.d\.m?ts$/.test(file),
    sort: (current, next) => current.localeCompare(next),
  })

  const screens: { name: string; screen: Screen<any> }[] = []
  for (const file of files) {
    screens.push({ name: screenName(fileURLToPath(file)), screen: await importScreen(file) })
  }
  return screens
}

async function importScreen(file: string): Promise<Screen<any>> {
  const name = basename(fileURLToPath(file))
  const label = humanize(screenName(name))
  try {
    const module = await import(file)
    if (Screen.isScreen(module.default)) return module.default
    return Screen.broken({ label }, [
      `${name} must export a screen as its default: export default defineScreen({ ... })`,
    ])
  } catch (error) {
    // The app's own error may say anything, so the page doesn't repeat it
    return Screen.broken({ label }, [`${name} couldn't be loaded`], error)
  }
}
