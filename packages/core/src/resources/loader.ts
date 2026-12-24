import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fsReadAll } from '@adonisjs/core/helpers'
import string from '@adonisjs/core/helpers/string'
import { Resource } from './define_resource.ts'

/**
 * Imports every resource file in `directory`. Each file must export a
 * resource as its default. A missing directory means no resources. A file
 * that throws or exports something else becomes a resource that says so,
 * rather than an error that stops the app (#128).
 */
export async function loadResources(directory: string): Promise<Resource<any, any>[]> {
  const files = await fsReadAll(directory, {
    pathType: 'url',
    ignoreMissingRoot: true,
    filter: (file) => /\.(ts|js|mts|mjs)$/.test(file) && !/\.d\.m?ts$/.test(file),
    sort: (current, next) => current.localeCompare(next),
  })

  const resources: Resource<any, any>[] = []
  for (const file of files) resources.push(await importResource(file))
  return resources
}

/**
 * The model a resource file is probably for, from its name as
 * `azu:resource` writes it: `order_item_resource.ts` → `OrderItem`
 */
function modelFromFile(name: string): string {
  const stem = name.replace(/\.(ts|js|mts|mjs)$/, '').replace(/[_-]?resource$/i, '')
  return string.pascalCase(string.singular(stem)) || 'UnnamedResource'
}

async function importResource(file: string): Promise<Resource<any, any>> {
  const name = basename(fileURLToPath(file))
  try {
    const module = await import(file)
    if (Resource.isResource(module.default)) {
      // Without a model it has no name of its own, but its file does
      return module.default.model
        ? module.default
        : Resource.broken(modelFromFile(name), `${name}: ${module.default.check().problems[0]}`)
    }
    return Resource.broken(
      modelFromFile(name),
      `${name} must export a resource as its default: export default defineResource(Model, { ... })`
    )
  } catch (error) {
    // The app's own error may say anything, so the page doesn't repeat it
    return Resource.broken(modelFromFile(name), `${name} couldn't be loaded`, error)
  }
}
