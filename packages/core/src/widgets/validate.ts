import { DEFAULT_RANGES, RANGE_NAMES, isRangeName, type RangeName } from '../shared/metrics.ts'
import { MAX_BUCKETS, bucketCounts } from './buckets.ts'
import { linkFilterValue } from './compute.ts'
import { Widget, type WidgetState } from './metrics.ts'

/**
 * What's wrong with a widget, as messages that name it (FR-24): a
 * `date()` column that isn't a date or datetime, `link()` filters the
 * resource doesn't have or values they don't take, and widgets missing
 * what their kind needs. A screen with any of them shows them instead of
 * opening; `azu:doctor` reports them too.
 */
export function widgetProblems(state: WidgetState): string[] {
  const problems: string[] = []
  const name = `the "${state.label}" widget`

  if (!state.resource) {
    if (!state.using) problems.push(`${name} needs a resource or using()`)
    if (!state.ability) {
      problems.push(
        `${name} uses using() without an ability: there's no resource to check access with, so add .ability()`
      )
    }
    return problems
  }

  const { resource } = state
  const model = resource.model
  if (!model) return problems
  if (state.dateColumn) {
    const type = (model.$getColumn(state.dateColumn)?.meta as { type?: string } | undefined)?.type
    if (type !== 'date' && type !== 'datetime') {
      problems.push(
        `${name}'s date() column, "${state.dateColumn}", isn't a date or datetime column on ${model.name}`
      )
    }
  }
  // A resource that can't open has its own problems, and the card says so (#128)
  const links = resource.problems.length === 0 ? Object.entries(state.link ?? {}) : []
  for (const [filter, value] of links) {
    if (!resource.filters().some((item) => item.name === filter)) {
      const names = resource.filters().map((item) => item.name)
      problems.push(
        `${name} links with the "${filter}" filter, which the "${resource.name}" resource doesn't have` +
          (names.length ? ` (it has ${names.join(', ')})` : '')
      )
    } else if (linkFilterValue(resource, filter, value) === null) {
      problems.push(`${name} links with ${filter}=${String(value)}, which that filter doesn't take`)
    }
  }
  if (state.kind === 'partition' && !state.groupBy) {
    problems.push(`${name} needs groupBy(): the column to break down by`)
  }
  if (state.kind === 'progress') {
    if (!state.dateColumn) problems.push(`${name} needs date(): the column its period applies to`)
    if (state.goal === null) problems.push(`${name} needs goal()`)
  }
  if (state.kind === 'trend') {
    if (!state.dateColumn) problems.push(`${name} needs date(): the column its buckets count along`)
    else if (
      state.bucket === 'hour' &&
      (model.$getColumn(state.dateColumn)?.meta as { type?: string } | undefined)?.type === 'date'
    ) {
      problems.push(
        `${name} counts by('hour') on "${state.dateColumn}", a date column with no time`
      )
    }
  }
  if (state.limit !== null && (!Number.isInteger(state.limit) || state.limit < 1)) {
    problems.push(`${name}'s limit() must be a whole number of rows, 1 or more`)
  }
  return problems
}

/**
 * What's wrong with a widgets screen (FR-24): it needs widgets made with
 * `metric`, each without problems of its own, no `data` beside them, and
 * ranges Azu knows.
 */
export function widgetsScreenProblems(
  label: string,
  options: { widgets: unknown; ranges?: unknown; data?: unknown }
): string[] {
  const { widgets, ranges } = options
  if (options.data !== undefined) {
    return [`The "${label}" screen has widgets and "data": widgets load their own data`]
  }
  if (!Array.isArray(widgets) || widgets.length === 0) {
    return [`The "${label}" screen's "widgets" needs at least one widget`]
  }
  if (!widgets.every((item) => Widget.isWidget(item))) {
    return [`The "${label}" screen's widgets must be made with metric.value() and the like`]
  }

  const problems = widgets
    .flatMap((item) => widgetProblems(item.state))
    .map((problem) => `The "${label}" screen: ${problem}`)

  if (ranges !== undefined) {
    if (!Array.isArray(ranges) || ranges.length === 0) {
      return [...problems, `The "${label}" screen's "ranges" needs at least one range`]
    }
    const unknown = ranges.find((range) => !isRangeName(range))
    if (unknown !== undefined) {
      return [
        ...problems,
        `The "${label}" screen's ranges include "${String(unknown)}"; ranges are ${RANGE_NAMES.join(', ')}`,
      ]
    }
  }
  const offered = (ranges as RangeName[] | undefined) ?? DEFAULT_RANGES
  const tooFine = widgets.flatMap((item) => bucketProblems(item.state, offered, true))
  return [...problems, ...tooFine.map((problem) => `The "${label}" screen: ${problem}`)]
}

/**
 * A trend's `by()` against the screen's ranges (FR-25): the ranges where
 * it needs more than `MAX_BUCKETS`. With `always`, only ranges where it
 * always does (the screen refuses those); otherwise ranges where it can
 * (`azu:doctor` reports those). A trend without `by()` follows the range
 * and never needs too many.
 */
export function bucketProblems(
  state: WidgetState,
  ranges: readonly RangeName[],
  always: boolean
): string[] {
  if (state.kind !== 'trend' || !state.bucket) return []
  const unit = state.bucket
  const over = ranges.filter((range) => {
    const counts = bucketCounts(unit, range)
    return (always ? counts.min : counts.max) > MAX_BUCKETS
  })
  if (over.length === 0) return []
  return [
    `the "${state.label}" trend counts by('${unit}'), which ${always ? 'needs' : 'can need'} more than ${MAX_BUCKETS} buckets for ${over.join(', ')}: use a longer unit, or leave by() out to follow the range`,
  ]
}
