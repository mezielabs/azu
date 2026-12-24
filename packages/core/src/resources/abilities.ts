import type { HttpContext } from '@adonisjs/core/http'
import type { Resource } from './define_resource.ts'

type PolicyBouncer = {
  with(policy: unknown): { allows(action: string, ...args: unknown[]): Promise<boolean> }
}

/**
 * Whether the user passes a method on the resource's policy, e.g.
 * `allows(ctx, resource, 'update', product)`. Fails closed: a missing
 * method, a missing policy, or no Bouncer at all means no. So does a
 * resource that can't open (#128), whoever asks. A policy that throws is
 * logged and denied.
 */
export async function allows(
  ctx: HttpContext,
  resource: Resource<any, any>,
  ability: string,
  ...args: unknown[]
): Promise<boolean> {
  if (resource.problems.length > 0) return false
  return policyAllows(ctx, resource, ability, ...args)
}

/**
 * Whether the user may see what's wrong with resources that can't open
 * (#128): each one's `viewList` must pass, so the message is no easier to
 * reach than the list would be. One with no policy to ask, such as a file
 * that didn't load, has only Azu's own message to show, so anyone past
 * the access gate may see that. `false` for no resources.
 */
export async function maySeeProblems(
  ctx: HttpContext,
  broken: Resource<any, any>[]
): Promise<boolean> {
  for (const resource of broken) {
    if (typeof resource.options.policy !== 'function') continue
    if (!(await policyAllows(ctx, resource, 'viewList'))) return false
  }
  return broken.length > 0
}

async function policyAllows(
  ctx: HttpContext,
  resource: Resource<any, any>,
  ability: string,
  ...args: unknown[]
): Promise<boolean> {
  const bouncer = (ctx as HttpContext & { bouncer?: PolicyBouncer }).bouncer
  const policy = resource.options.policy as { prototype?: Record<string, unknown> } | undefined
  if (!bouncer || typeof policy?.prototype?.[ability] !== 'function') return false

  try {
    return await bouncer.with(policy).allows(ability, ...args)
  } catch (error) {
    ctx.logger.warn(
      { err: error },
      `Azu denied "${ability}" on "${resource.name}": its policy couldn't be checked`
    )
    return false
  }
}
