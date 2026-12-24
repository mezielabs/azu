import { LIST_PARAMS } from '../shared/list_filters.ts'
import type { Resource } from './define_resource.ts'

/**
 * Why a resource can't open (#128). `message` is Azu's own and shows on
 * the page; `cause` is an error something threw, which may say anything,
 * so only the log and `azu:doctor` have it.
 */
export type Problem = { message: string; cause?: unknown }

/** The options that take a list of builders, and what builds them */
const BUILDERS = {
  columns: 'column.text() and the like',
  fields: 'field.text() and the like',
  filters: 'filter.select() and the like',
  actions: 'action.row() or action.bulk()',
} as const

function isBuilder(value: unknown): value is { name: string; toJSON(): unknown } {
  return typeof (value as { toJSON?: unknown } | null | undefined)?.toJSON === 'function'
}

/**
 * What's wrong with a resource's definition: all of it, not only the
 * first mistake. It never throws, because it runs while the app boots.
 */
export function resourceProblems(resource: Resource<any, any>): Problem[] {
  if (!resource.model) {
    return [
      {
        message:
          "defineResource() needs a Lucid model. If you passed one, a circular import may have left it undefined when the resource's file ran",
      },
    ]
  }

  const problems: Problem[] = []
  const { name } = resource
  const options = resource.options as unknown as Record<string, unknown>
  const lists: Record<string, { name: string }[]> = {}
  for (const [option, builder] of Object.entries(BUILDERS)) {
    const items = options[option] ?? []
    if (Array.isArray(items) && items.every(isBuilder)) lists[option] = items
    else {
      problems.push({
        message: `Resource "${name}" has something in "${option}" that isn't made with ${builder}`,
      })
    }
  }

  if (lists.actions?.some((item) => item.name === 'delete')) {
    problems.push({
      message: `Resource "${name}" declares an action named "delete", which is Azu's built-in Delete. Name it differently.`,
    })
  }

  const filters = (lists.filters ?? []).map((item) => item.name)
  for (const filter of new Set(filters)) {
    if ((LIST_PARAMS as readonly string[]).includes(filter)) {
      problems.push({
        message: `Resource "${name}" has a filter named "${filter}", which the list uses for its own URL parameter. Give it a label that names it differently.`,
      })
    }
    if (filters.indexOf(filter) !== filters.lastIndexOf(filter)) {
      problems.push({
        message: `Resource "${name}" has two filters named "${filter}"; each needs its own URL parameter.`,
      })
    }
  }

  // Anything else that stops the definition from being read at all
  if (Object.keys(lists).length === Object.keys(BUILDERS).length) {
    try {
      resource.toSchema()
    } catch (cause) {
      problems.push({ message: `Resource "${name}" couldn't be checked`, cause })
    }
  }
  return problems
}
