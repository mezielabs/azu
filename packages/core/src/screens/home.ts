import type { Azu } from '../azu.ts'
import type { AzuConfig } from '../types.ts'

/**
 * What's wrong with `home` in config/azu.ts, or `null`: it must name a
 * registered screen or resource (FR-22). Checked once the app has
 * started, after `start/azu.ts` has registered its own. One that names a
 * screen or resource that can't open is fine: its page says what to fix.
 */
export function homeProblem(config: Pick<AzuConfig, 'home'>, azu: Azu): string | null {
  const { home } = config
  if (home === null) return null
  if (typeof home === 'string') {
    if (azu.screens.has(home)) return null
    const names = azu.screens.all().map((entry) => entry.name)
    return (
      `"home" in config/azu.ts is "${home}", but no screen has that name` +
      (names.length > 0 ? ` (screens: ${names.join(', ')})` : '. Screens live in app/admin/screens')
    )
  }
  const { resources } = azu
  if (resources.get(home.resource) || resources.brokenNamed(home.resource).length > 0) return null
  return `"home" in config/azu.ts is { resource: "${home.resource}" }, but no resource has that name`
}

/**
 * Whether a missing `home` resource may be one whose file didn't load
 * (#128): Azu only guesses that one's name, so `home` may well be right.
 */
export function homeMayNotHaveLoaded(config: Pick<AzuConfig, 'home'>, azu: Azu): boolean {
  return (
    typeof config.home === 'object' &&
    config.home !== null &&
    azu.resources.allBroken().some((resource) => resource.isStandIn)
  )
}
