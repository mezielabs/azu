import { FILE_KINDS } from '../files/uploads.ts'
import { Resource, resourceName } from './define_resource.ts'

type AnyResource = Resource<any, any>

const opens = (resource: AnyResource) => resource.problems.length === 0

/**
 * The resources mounted in the admin panel, by URL name.
 *
 * `get()`, `all()` and `forModel()` only ever return resources that can
 * open. One with problems is only reachable through the `broken…()`
 * methods, which say what's wrong with it, so nothing reads or writes
 * through it by accident (#128).
 */
export class ResourceRegistry {
  #resources = new Map<string, AnyResource[]>()
  #hasDrive: () => boolean

  constructor(options: { hasDrive?: () => boolean } = {}) {
    this.#hasDrive = options.hasDrive ?? (() => true)
  }

  /**
   * Registering the same resource twice is a no-op. A resource that can't
   * work is kept with its problems, and shows them instead of opening: a
   * definition that can't work, `file` or `image` fields without Drive,
   * something that isn't a resource. Two with one URL name both are, since
   * Azu can't tell which was meant. It never throws: this runs while the
   * app boots (#128).
   */
  register(...resources: AnyResource[]): this {
    for (const given of resources) {
      const resource = Resource.isResource(given)
        ? given.check()
        : Resource.broken(
            'UnknownResource',
            'Azu can only register resources created with defineResource()'
          )
      const named = this.#resources.get(resource.name) ?? []
      if (named.includes(resource)) continue

      this.#checkDrive(resource)
      // Without its model, or its file, a resource's name isn't its own to clash over
      const hasOwnName = (item: AnyResource) => !item.isStandIn && Boolean(item.model)
      const rival = hasOwnName(resource) ? named.find(hasOwnName) : undefined
      if (rival) {
        const problem =
          `Two admin resources are named "${resource.name}" (${rival.model.name} and ${resource.model.name}). ` +
          'The name comes from the model, so keep one resource per model name.'
        rival.report(problem)
        resource.report(problem)
      }
      this.#resources.set(resource.name, [...named, resource])
    }
    return this
  }

  /** `file` and `image` fields store uploads with Drive, an optional peer */
  #checkDrive(resource: AnyResource) {
    // Read from the options, since a broken resource may have no schema
    const fields: unknown = resource.options.fields
    if (!Array.isArray(fields) || this.#hasDrive()) return
    const uploads = fields.filter((field) => FILE_KINDS.has(field?.kind))
    if (uploads.length === 0) return
    const names = uploads.map((field) => `"${field.name}"`).join(', ')
    resource.report(
      `Resource "${resource.name}" has file or image fields (${names}), which store uploads with Drive, and Drive isn't set up. ` +
        'Install it with "node ace add @adonisjs/drive".'
    )
  }

  get(name: string): AnyResource | undefined {
    return this.#resources.get(name)?.find(opens)
  }

  all(): AnyResource[] {
    return [...this.#resources.values()].flat().filter(opens)
  }

  /**
   * The first resource for a model, e.g. to link a related record.
   */
  forModel(model: unknown): AnyResource | undefined {
    return this.all().find((resource) => resource.model === model)
  }

  /** Every resource that can't open, for the log and `azu:doctor` */
  allBroken(): AnyResource[] {
    return [...this.#resources.values()].flat().filter((resource) => !opens(resource))
  }

  /**
   * The resources behind a URL name that can't open, when none by that
   * name can: two of them when they clash.
   */
  brokenNamed(name: string): AnyResource[] {
    const named = this.#resources.get(name) ?? []
    return named.some(opens) ? [] : named
  }

  /**
   * A model's resource when it can't open. One whose file didn't load is
   * matched by the name it would have had.
   */
  brokenFor(model: { name: string }): AnyResource | undefined {
    if (this.forModel(model)) return undefined
    const broken = this.allBroken()
    return (
      broken.find((resource) => resource.model === model) ??
      broken.find((resource) => resource.isStandIn && resource.name === resourceName(model.name))
    )
  }
}
