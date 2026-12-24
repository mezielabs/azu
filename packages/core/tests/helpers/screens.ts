import type { Assert } from '@japa/assert'
import type { Screen } from '../../src/screens/define_screen.ts'

/**
 * A misconfigured screen records its problems instead of throwing, so
 * the app still boots (#100). Checks one of them matches.
 */
export function assertProblem(assert: Assert, make: () => Screen<any>, expected: RegExp) {
  assert.match(make().problems.join('\n'), expected)
}
