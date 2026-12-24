import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import type { Azu } from '../azu.ts'
import { renderPage } from '../render.ts'
import { maySeeProblems } from '../resources/abilities.ts'
import type { AzuConfig } from '../types.ts'

/**
 * Resource routes that answer `fetch()` with JSON, never a page. Both
 * keys, because actions report a `message` and options an `error`.
 */
const JSON_ROUTES = new Set([
  'azu.resources.actions.run',
  'azu.resources.fields.options',
  'azu.resources.filters.options',
])

/**
 * Every `/resources/:resource` route goes through here, after the access
 * gate. A resource that can't open (#128) is answered on the spot, before
 * any of its queries, hooks, policies on records or handlers run: a 500
 * with what to fix for a user who passes its policy's `viewList`, else a
 * 403. A resource that works, or doesn't exist, carries on to its route.
 */
export async function answerBroken(
  ctx: HttpContext,
  next: NextFn,
  context: { config: AzuConfig; azu: Azu }
) {
  const broken = context.azu.resources.brokenNamed(ctx.params.resource)
  if (broken.length === 0) return next()

  const json = JSON_ROUTES.has(ctx.route?.name ?? '')
  // Middleware return values aren't sent, so each answer is sent explicitly
  if (!(await maySeeProblems(ctx, broken))) {
    ctx.response.status(403)
    return ctx.response.send(
      json
        ? { message: 'Forbidden', error: 'Forbidden' }
        : await renderPage(ctx, context, 'azu/errors/forbidden', {})
    )
  }

  const [resource] = broken
  ctx.response.status(500)
  if (json) {
    const message = `The ${resource.label} resource can't be used until its configuration is fixed. Its page says what to fix.`
    return ctx.response.send({ message, error: message })
  }
  return ctx.response.send(
    await renderPage(ctx, context, 'azu/errors/screen', {
      // The page takes a screen; a resource's page has the same name, label and group
      screen: {
        name: resource.name,
        label: resource.label,
        group: resource.options.group ?? null,
        icon: resource.options.icon ?? null,
        component: null,
        form: false,
        widgets: false,
      },
      // Two that clash both have the message about it
      problems: [...new Set(broken.flatMap((item) => item.problems))],
    })
  )
}
