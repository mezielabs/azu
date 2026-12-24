import string from '@adonisjs/core/helpers/string'
import { humanize } from './labels.ts'
import type { HttpContext } from '@adonisjs/core/http'
import type { LucidModel, ModelQueryBuilderContract } from '@adonisjs/lucid/types/model'
import type { ResourceSchema } from '../schema.ts'
import { Action, type ActionFor } from './actions.ts'
import type { ColumnFor } from './columns.ts'
import type { FieldFor } from './fields.ts'
import type { Filter, FilterFor } from './filters.ts'
import { SLOT_NAMES, type SlotName } from '../shared/slots.ts'
import type { PolicyClass, Row, StringAttribute, StringColumn } from './model_types.ts'
import { resourceProblems, type Problem } from './problems.ts'

/**
 * Anything with VineJS's `validate()`: a compiled VineJS validator.
 */
export type ValidatorLike = { validate(data: any, options?: any): Promise<any> }

type Hook<M extends LucidModel> = (record: Row<M>, ctx: HttpContext) => unknown

/**
 * Options for `defineResource`. Every name is checked against `M`, and
 * every ability against `P`.
 */
export type ResourceOptions<
  M extends LucidModel,
  P extends PolicyClass,
  C extends ColumnFor<M> = ColumnFor<M>,
> = {
  /** Navigation and page title. Defaults to the plural model name. */
  label?: string
  /** Defaults to the model name, in sentence case. */
  singularLabel?: string
  /** Navigation group. */
  group?: string
  /**
   * Navigation icon: a Lucide icon name in kebab case, `'package'` or
   * `'shopping-cart'` (lucide.dev/icons). Shown when the app has
   * `lucide-react` installed; the `azu()` Vite plugin bundles only the
   * icons resources name.
   */
  icon?: string
  /**
   * Position in its navigation group: lower comes first. Resources
   * without one follow, in label order.
   */
  order?: number
  /** The attribute that names a record, e.g. in a `belongsTo` select. */
  title?: StringAttribute<M>
  /** Columns the list search looks in. Must be persisted. */
  search?: StringColumn<M>[]
  /** The Bouncer policy. A missing method means denied. */
  policy: P
  validators?: {
    create?: ValidatorLike
    update?: ValidatorLike
    /**
     * VineJS metadata. Defaults to `{ record }`: the record being
     * edited on update, `undefined` on create.
     */
    meta?: (input: { record: Row<M> | undefined; ctx: HttpContext }) => Record<string, unknown>
  }
  /** Scopes every query, e.g. to preload relations shown in columns. */
  query?: (query: ModelQueryBuilderContract<M>) => unknown
  columns?: C[]
  fields?: FieldFor<M, P>[]
  filters?: FilterFor<M>[]
  actions?: ActionFor<M, P>[]
  beforeSave?: Hook<M>
  afterSave?: Hook<M>
  beforeDelete?: Hook<M>
  /**
   * Components from `inertia/admin/components`, by registered name,
   * rendered at named places on this resource's pages (FR-15):
   *
   * - `header`: under the page title, on every page
   * - `toolbar`: beside the page's own buttons (New, Edit), on every page
   * - `beforeTable`: above the list's table
   * - `afterForm`: under the create and edit forms
   *
   * Each gets `SlotProps`.
   */
  slots?: Partial<Record<SlotName, string>>
}

/**
 * The built-in Delete actions, which the action endpoint runs itself.
 */
const BUILT_IN_DELETE = new WeakSet<object>()

function builtInDelete(kind: 'row' | 'bulk', confirm: string) {
  const deleteAction = new Action(kind, 'delete')
    .label('Delete')
    .confirm(confirm)
    .ability('delete')
    .destructive()
  BUILT_IN_DELETE.add(deleteAction)
  return deleteAction
}

/**
 * Whether an action is the built-in Delete.
 */
export function isBuiltInDelete(candidate: object): boolean {
  return BUILT_IN_DELETE.has(candidate)
}

/** A model's class name; empty when there's no model to name */
function modelName(model: unknown): string {
  const name = (model as { name?: unknown } | null | undefined)?.name
  return typeof name === 'string' ? name : ''
}

/** A resource's URL name from its model's: `OrderItem` → `order-items` */
export function resourceName(model: string): string {
  return model === '' ? '' : string.dashCase(string.plural(model))
}

/**
 * Brands resources across module copies, so discovery can recognise
 * them even if two copies of the package are loaded.
 */
const RESOURCE = Symbol.for('mezielabs.azu.resource')

/**
 * An admin resource: a Lucid model plus how Azu shows and edits it.
 * Create one with `defineResource`.
 */
export class Resource<
  M extends LucidModel = LucidModel,
  P extends PolicyClass = PolicyClass,
  C = unknown,
> {
  readonly [RESOURCE] = true
  /** Type-only: the resource's columns, so metrics know its decimal ones (FR-24) */
  declare readonly __columns: C

  /** URL name: `Product` → `products`, `OrderItem` → `order-items` */
  readonly name: string
  readonly options: ResourceOptions<M, P>

  constructor(
    readonly model: M,
    options: ResourceOptions<M, P>
  ) {
    // Never throws: this runs while the app boots (#128). `check()` says what's missing
    this.name = resourceName(modelName(model)) || 'unnamed-resource'
    this.options = options ?? ({} as ResourceOptions<M, P>)
  }

  #problems: Problem[] = []
  #checked = false
  #standIn = false

  /**
   * Why the resource can't open, as messages for the developer (#128).
   * Empty for one that works. Nothing reads or writes through a resource
   * with problems: its pages show these instead, so a mistake in one
   * resource doesn't stop the app from booting.
   */
  get problems(): readonly string[] {
    return this.#problems.map((problem) => problem.message)
  }

  /**
   * The problems with the errors behind them, for the log and
   * `azu:doctor`, never the page.
   *
   * @internal
   */
  get problemDetails(): readonly Problem[] {
    return this.#problems
  }

  /**
   * Whether this stands in for a resource Azu couldn't get (`broken()`):
   * it has no real model or options, and its name is a guess.
   *
   * @internal
   */
  get isStandIn(): boolean {
    return this.#standIn
  }

  /**
   * Records why the resource can't open. The registry adds what it finds,
   * such as a second resource with the same name.
   *
   * @internal
   */
  report(message: string, cause?: unknown): void {
    this.#problems.push({ message, cause })
  }

  /**
   * Checks the definition once, recording what can't work.
   *
   * @internal
   */
  check(): this {
    if (this.#checked) return this
    this.#checked = true
    for (const { message, cause } of resourceProblems(this)) this.report(message, cause)
    return this
  }

  /**
   * Stands in for a resource Azu couldn't get, such as a file that throws
   * on import, so the panel can say so at the URL it would have had.
   *
   * @internal
   */
  static broken(model: string, message: string, cause?: unknown): Resource<any, any> {
    const resource = new Resource<any, any>({ name: model } as never, {} as never)
    resource.#checked = true
    resource.#standIn = true
    resource.report(message, cause)
    return resource
  }

  static isResource(value: unknown): value is Resource {
    return typeof value === 'object' && value !== null && RESOURCE in value
  }

  #actions: Action<'row' | 'bulk', any, any, any>[] | null = null

  /**
   * The resource's filters (FR-13). Each is a URL query parameter named
   * after it, so two filters can't share a name, and none may take one
   * of the list's own parameters (`page`, `sort`, `search`…): `check()`
   * reports either.
   */
  filters(): Filter<any, string, any>[] {
    return (this.options.filters ?? []) as Filter<any, string, any>[]
  }

  /**
   * The resource's actions, then the built-in Delete (row and bulk) when
   * the policy has a `delete` method. A missing method means no Delete.
   */
  actions(): Action<'row' | 'bulk', any, any, any>[] {
    if (this.#actions) return this.#actions
    const declared = (this.options.actions ?? []) as Action<'row' | 'bulk', any, any, any>[]
    const policy = this.options.policy as { prototype?: Record<string, unknown> } | undefined
    const deletes =
      typeof policy?.prototype?.delete === 'function'
        ? [
            builtInDelete('row', `Delete this ${this.singularLabel.toLowerCase()}?`),
            builtInDelete('bulk', `Delete the selected ${this.label.toLowerCase()}?`),
          ]
        : []
    this.#actions = [...declared, ...deletes]
    return this.#actions
  }

  get label(): string {
    return this.options.label ?? humanize(string.plural(modelName(this.model)))
  }

  get singularLabel(): string {
    return this.options.singularLabel ?? humanize(modelName(this.model))
  }

  /**
   * The plain-JSON schema the front end renders from. Handlers, hooks,
   * validators and the policy stay on the server.
   */
  toSchema(): ResourceSchema {
    return {
      name: this.name,
      label: this.label,
      singularLabel: this.singularLabel,
      group: this.options.group ?? null,
      icon: this.options.icon ?? null,
      title: this.options.title ?? null,
      search: [...(this.options.search ?? [])],
      columns: (this.options.columns ?? []).map((column) => {
        const schema = column.toJSON()
        // A select field's labels name the column's values too, else a
        // select filter's of the same name
        const options =
          (this.options.fields ?? [])
            .map((item) => item.toJSON())
            .find((item) => item.name === schema.name && item.kind === 'select')?.options ??
          this.filters()
            .map((item) => item.toJSON())
            .find((item) => item.name === schema.name && item.kind === 'select')?.options
        return options ? { ...schema, labels: options } : schema
      }),
      fields: (this.options.fields ?? []).map((item) => item.toJSON()),
      filters: this.filters().map((item) => item.toJSON()),
      actions: this.actions().map((item) => item.toJSON()),
      slots: Object.fromEntries(
        SLOT_NAMES.map((slot) => [slot, this.options.slots?.[slot] ?? null])
      ) as Record<SlotName, string | null>,
    }
  }
}

/**
 * Defines an admin resource for a Lucid model. Names are typed against
 * the model and abilities against the policy, so a typo fails `tsc`.
 * Export it as the default from a file in `app/admin/resources`.
 *
 * Options that can't work don't throw, since this runs while the app
 * boots: the resource shows what's wrong instead of opening
 * (`resource.problems`), and `azu:doctor` reports it (#128).
 *
 * @example
 * ```ts
 * export default defineResource(Product, {
 *   policy: ProductPolicy,
 *   title: 'name',
 *   columns: [column.text('name').sortable()],
 * })
 * ```
 */
export function defineResource<
  Model extends LucidModel,
  Policy extends PolicyClass,
  Columns extends ColumnFor<NoInfer<Model>> = ColumnFor<NoInfer<Model>>,
>(
  model: Model,
  options: ResourceOptions<NoInfer<Model>, Policy, Columns>
): Resource<Model, Policy, Columns> {
  return new Resource(model, options as ResourceOptions<Model, Policy>).check() as Resource<
    Model,
    Policy,
    Columns
  >
}
