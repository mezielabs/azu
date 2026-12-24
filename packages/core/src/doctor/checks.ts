import { introspectValidator, isIntrospectable } from '../forms/introspect.ts'
import { FORM_KINDS, inputName, validatorFor, type FormMode } from '../forms/form_fields.ts'
import { PAGE_NAMES, readStamp, sourceHash, type PageName } from '../publish/pages.ts'
import { isBuiltInDelete, type Resource } from '../resources/define_resource.ts'
import type { Screen } from '../screens/define_screen.ts'
import { bucketProblems, widgetProblems } from '../widgets/validate.ts'
import { SLOT_NAMES } from '../shared/slots.ts'
import type { AzuConfig } from '../types.ts'

/**
 * One thing `azu:doctor` found (FR-15). Errors mean configuration that
 * can't work as written; warnings, something that works but probably
 * isn't what was meant; notes, what doctor couldn't check.
 */
export type Finding = {
  level: 'error' | 'warning' | 'note'
  area:
    | 'config'
    | 'resources'
    | 'policies'
    | 'validators'
    | 'components'
    | 'screens'
    | 'widgets'
    | 'published pages'
  message: string
}

/**
 * Resources that can't open (#128): each shows its problems instead. All
 * of them, once each: two that clash both have the message about it.
 */
export function checkResources(broken: Resource<any, any>[]): Finding[] {
  const findings = broken.flatMap((resource) =>
    resource.problemDetails.map(({ message, cause }) => ({
      level: 'error' as const,
      area: 'resources' as const,
      message: `${resource.name}: ${message}${cause === undefined ? '' : ` (${causeMessage(cause)})`}`,
    }))
  )
  return findings.filter(
    (finding, index) => findings.findIndex((item) => item.message === finding.message) === index
  )
}

/**
 * Whether the other checks can read a resource that can't open, so doctor
 * reports everything about it at once: not a stand-in for a file that
 * didn't load, nor one whose definition can't be read.
 */
export function isReadable(resource: Resource<any, any>): boolean {
  if (resource.isStandIn || !resource.model) return false
  try {
    resource.toSchema()
    return true
  } catch {
    return false
  }
}

function hasMethod(resource: Resource<any, any>, method: string): boolean {
  const policy = resource.options.policy as { prototype?: Record<string, unknown> } | undefined
  return typeof policy?.prototype?.[method] === 'function'
}

function policyName(resource: Resource<any, any>): string {
  return (resource.options.policy as { name?: string } | undefined)?.name || 'its policy'
}

/**
 * Policy methods the resource relies on and the policy doesn't have. A
 * missing method means denied, so each one quietly hides something.
 */
export function checkPolicies(resources: Resource<any, any>[]): Finding[] {
  const findings: Finding[] = []
  const add = (level: Finding['level'], resource: Resource<any, any>, text: string) =>
    findings.push({ level, area: 'policies', message: `${resource.name}: ${text}` })

  for (const resource of resources) {
    const policy = policyName(resource)
    const schema = resource.toSchema()
    if (!hasMethod(resource, 'viewList')) {
      add('warning', resource, `${policy} has no viewList, so no one sees the resource`)
    }
    if (!hasMethod(resource, 'view')) {
      add('warning', resource, `${policy} has no view, so no record opens`)
    }
    const formFields = schema.fields.filter((field) => FORM_KINDS.has(field.kind))
    if (formFields.length > 0) {
      for (const method of ['create', 'update'] as const) {
        if (!hasMethod(resource, method)) {
          add('warning', resource, `${policy} has no ${method}, so the ${method} form never shows`)
        }
      }
    }
    for (const item of resource.actions()) {
      if (isBuiltInDelete(item)) continue
      const ability = item.effectiveAbility
      if (!hasMethod(resource, ability)) {
        add(
          'error',
          resource,
          `the ${item.kind} action "${item.name}" checks ${ability}, which ${policy} doesn't have, so it never runs`
        )
      }
    }
    for (const field of schema.fields) {
      if (field.ability && !hasMethod(resource, field.ability)) {
        add(
          'warning',
          resource,
          `the "${field.name}" field checks ${field.ability}, which ${policy} doesn't have, so it never shows`
        )
      }
    }
  }
  return findings
}

/**
 * Form fields whose input the validator doesn't declare. VineJS drops
 * undeclared keys, so whatever the user enters there is never saved.
 */
export function checkValidators(resources: Resource<any, any>[]): Finding[] {
  const findings: Finding[] = []
  for (const resource of resources) {
    const fields = resource
      .toSchema()
      .fields.filter((field) => FORM_KINDS.has(field.kind) && !field.readOnly)
    const forms = [
      { mode: 'create', method: 'create' },
      { mode: 'edit', method: 'update' },
    ] as const satisfies { mode: FormMode; method: string }[]
    for (const { mode, method } of forms) {
      const shown = fields.filter((field) => !field.visibleOn || field.visibleOn === mode)
      if (shown.length === 0 || !hasMethod(resource, method)) continue

      const validator = validatorFor(resource, mode)
      // Update falls back to the create validator
      const which = method === 'update' && !resource.options.validators?.update ? 'create' : method
      if (!validator) {
        findings.push({
          level: 'error',
          area: 'validators',
          message: `${resource.name}: there's no ${method} validator, so saving the ${method} form fails`,
        })
        continue
      }
      if (!isIntrospectable(validator)) {
        findings.push({
          level: 'note',
          area: 'validators',
          message: `${resource.name}: the ${which} validator isn't a VineJS 4 validator, so its fields can't be checked`,
        })
        continue
      }
      const declared = introspectValidator(validator)
      for (const field of shown) {
        const input = inputName(resource, field)
        if (declared.has(input)) continue
        findings.push({
          level: 'error',
          area: 'validators',
          message:
            `${resource.name}: the ${which} validator has no "${input}" for the "${field.name}" field, ` +
            "so what users enter there isn't saved",
        })
      }
    }
  }
  return findings
}

/**
 * Screens that can't open (#100): each shows its problems instead. Under
 * `widgets` for a widgets screen. The other checks take the screens that
 * work, since these may lack anything.
 */
export function checkScreens(screens: { name: string; screen: Screen<any> }[]): Finding[] {
  return screens.flatMap(({ name, screen }) =>
    screen.problems.map((problem) => ({
      level: 'error' as const,
      area: screen.widgets === undefined ? ('screens' as const) : ('widgets' as const),
      message: `${name}: ${problem}${screen.cause === undefined ? '' : ` (${causeMessage(screen.cause)})`}`,
    }))
  )
}

function causeMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/**
 * A form screen's fields whose input its validator doesn't declare
 * (FR-23), as `checkValidators` does for resources. Read-only fields
 * aren't saved, so they're left out.
 */
export function checkScreenValidators(screens: { name: string; screen: Screen<any> }[]): Finding[] {
  const findings: Finding[] = []
  for (const { name, screen } of screens) {
    const form = screen.form
    if (!form) continue
    if (!isIntrospectable(form.validator)) {
      findings.push({
        level: 'note',
        area: 'validators',
        message: `the ${name} screen's validator isn't a VineJS 4 validator, so its fields can't be checked`,
      })
      continue
    }
    const declared = introspectValidator(form.validator)
    for (const item of form.fields) {
      const field = item.toJSON()
      if (field.readOnly || declared.has(field.name)) continue
      findings.push({
        level: 'error',
        area: 'validators',
        message:
          `the ${name} screen's validator has no "${field.name}", ` +
          "so what users enter in that field isn't saved",
      })
    }
  }
  return findings
}

/**
 * Widgets on screens (FR-24) that can't work as written: a `link()`
 * filter the resource doesn't have, a `date()` column that isn't a date
 * or datetime (errors; the screen refuses these too), a resource that
 * can't open (#128, an error), and one whose policy has no `viewList`, so
 * the widget never shows (warning).
 */
export function checkWidgets(screens: { name: string; screen: Screen<any> }[]): Finding[] {
  const findings: Finding[] = []
  for (const { name, screen } of screens) {
    for (const widget of screen.widgets ?? []) {
      // A by() too fine for one of the screen's ranges: that range's card fails
      for (const problem of bucketProblems(widget.state, screen.ranges, false)) {
        findings.push({
          level: 'error',
          area: 'widgets',
          message: `the ${name} screen: ${problem}`,
        })
      }
      for (const problem of widgetProblems(widget.state)) {
        findings.push({
          level: 'error',
          area: 'widgets',
          message: `the ${name} screen: ${problem}`,
        })
      }
      const resource = widget.state.resource
      if (resource && resource.problems.length > 0) {
        findings.push({
          level: 'error',
          area: 'widgets',
          message: `the ${name} screen's "${widget.state.label}" widget reads ${resource.name}, which can't open, so it shows an error`,
        })
      } else if (resource && !hasMethod(resource, 'viewList')) {
        findings.push({
          level: 'warning',
          area: 'widgets',
          message: `the ${name} screen's "${widget.state.label}" widget reads ${resource.name}, and ${policyName(resource)} has no viewList, so it never shows`,
        })
      }
    }
  }
  return findings
}

/**
 * Component names that fields, columns, slots and screens use, which no
 * file in `inertia/admin/components` registers. Azu then renders its own
 * control, nothing for a slot, or an error for a screen.
 */
export function checkComponents(
  resources: Resource<any, any>[],
  registered: Map<string, string[]>,
  screens: { name: string; screen: Screen<any> }[] = []
): Finding[] {
  const findings: Finding[] = []
  for (const [name, files] of registered) {
    if (files.length > 1) {
      findings.push({
        level: 'warning',
        area: 'components',
        message: `${files.join(' and ')} both register ${name}; only one is used`,
      })
    }
  }
  for (const resource of resources) {
    const schema = resource.toSchema()
    const uses = [
      ...schema.fields.map((field) => [`the "${field.name}" field`, field.component] as const),
      ...schema.columns.map((column) => [`the "${column.name}" column`, column.component] as const),
      ...SLOT_NAMES.map((slot) => [`the ${slot} slot`, schema.slots[slot]] as const),
    ]
    for (const [where, name] of uses) {
      if (!name || registered.has(name)) continue
      findings.push({
        level: 'error',
        area: 'components',
        message: `${resource.name}: ${where} uses ${name}, but no file in inertia/admin/components registers it`,
      })
    }
  }
  // A screen without its component renders an error in its place (FR-20)
  for (const { name, screen } of screens) {
    const component = screen.options.component
    if (component === undefined || registered.has(component)) continue
    findings.push({
      level: 'error',
      area: 'components',
      message: `the ${name} screen uses ${component}, but no file in inertia/admin/components registers it`,
    })
  }
  return findings
}

/**
 * Pages in `inertia/admin/pages`, checked against the installed
 * `@mezielabs/azu-react`: a stamped copy whose original changed since it
 * was published has drifted.
 */
export function checkPublished(
  files: { page: string; content: string }[],
  pkg: { version: string; sources: Map<PageName, string | null> } | null
): Finding[] {
  const findings: Finding[] = []
  const add = (level: Finding['level'], message: string) =>
    findings.push({ level, area: 'published pages', message })

  for (const file of files) {
    const path = `inertia/admin/pages/${file.page}.tsx`
    if (!(PAGE_NAMES as readonly string[]).includes(file.page)) {
      add('warning', `${path}: Azu has no page named ${file.page}, so this file is never rendered`)
      continue
    }
    const stamp = readStamp(file.content)
    if (!stamp) {
      add('note', `${path} has no azu:publish stamp, so it can't be checked for drift`)
      continue
    }
    if (stamp.page !== file.page) {
      add('warning', `${path} was published as ${stamp.page}; it now replaces ${file.page}`)
    }
    if (!pkg) {
      add('warning', `${path}: @mezielabs/azu-react isn't installed, so drift can't be checked`)
      continue
    }
    const source = pkg.sources.get(file.page as PageName)
    if (!source) {
      add('warning', `${path}: @mezielabs/azu-react ${pkg.version} has no ${file.page} page`)
      continue
    }
    if (sourceHash(source) !== stamp.hash) {
      add(
        'warning',
        `${path} drifted: Azu's original changed since it was published from @mezielabs/azu-react ` +
          `${stamp.version} (installed: ${pkg.version}). Compare it with ` +
          `node_modules/@mezielabs/azu-react/src/pages/${file.page}.tsx, then merge the changes or ` +
          `run node ace azu:publish ${file.page} --force`
      )
    }
  }
  return findings
}

/**
 * What `checkConfig` needs to know about the app, gathered by the
 * command.
 */
export type ConfigFacts = {
  config: AzuConfig
  /** Guards in config/auth.ts; `null` without one */
  guards: string[] | null
  /** Disks in config/drive.ts; `null` without one */
  disks: string[] | null
  /**
   * Disks `file` and `image` fields store on (`undefined`: the default).
   * Without Drive at all, the resources say so themselves (#128)
   */
  uploadDisks: (string | undefined)[]
  entryExists: boolean
  /** vite.config.ts's source; `null` without one */
  viteConfig: string | null
  /** Whether `resources.autoload` exists; `null` when autoload is off */
  autoloadExists: boolean | null
  resourceCount: number
  /** Registered screen names (FR-20) */
  screenNames?: string[]
  /** Names of the registered resources that can open */
  resourceNames?: string[]
  /** Names of those that can't (#128) */
  brokenResourceNames?: string[]
}

/**
 * Settings in config/azu.ts that point at things the app doesn't have.
 * Values `defineConfig` validates (perPage, timezone, brand.color) fail
 * at boot, before doctor runs.
 */
export function checkConfig(facts: ConfigFacts): Finding[] {
  const findings: Finding[] = []
  const add = (level: Finding['level'], message: string) =>
    findings.push({ level, area: 'config', message })
  const { config } = facts

  if (facts.guards === null) {
    add('error', 'config/auth.ts is missing, so no one can sign in to the admin panel')
  } else if (config.guard && !facts.guards.includes(config.guard)) {
    add(
      'error',
      `"guard" is "${config.guard}", but config/auth.ts has only ${facts.guards.join(', ') || 'no guards'}`
    )
  }

  if (facts.uploadDisks.length > 0 && facts.disks !== null) {
    const named = new Set(
      [config.defaultDisk, ...facts.uploadDisks].filter(
        (disk): disk is string => typeof disk === 'string'
      )
    )
    for (const disk of named) {
      if (!facts.disks.includes(disk)) {
        add('error', `uploads use the "${disk}" disk, which config/drive.ts doesn't define`)
      }
    }
  }

  if (!facts.entryExists) {
    add('error', `"entry" is ${config.entry}, which doesn't exist`)
  }
  if (facts.viteConfig === null) {
    add('error', 'vite.config.ts is missing, so the admin assets are never built')
  } else if (!/@mezielabs\/azu\/vite/.test(facts.viteConfig)) {
    add('error', "vite.config.ts doesn't use the azu() plugin from @mezielabs/azu/vite")
  }

  if (facts.autoloadExists === false) {
    add('warning', `"resources.autoload" is ${config.resources.autoload}, which doesn't exist`)
  }
  if (facts.resourceCount === 0) {
    add('warning', 'no resources are registered, so the admin panel is empty')
  }

  // The home screen or resource (FR-22); the web server throws for these too, once it listens
  const { home } = config
  if (typeof home === 'string' && !(facts.screenNames ?? []).includes(home)) {
    add('error', `"home" is "${home}", but no screen has that name`)
  } else if (
    home &&
    typeof home === 'object' &&
    !(facts.resourceNames ?? []).includes(home.resource)
  ) {
    add(
      'error',
      (facts.brokenResourceNames ?? []).includes(home.resource)
        ? `"home" is { resource: "${home.resource}" }, which can't open`
        : `"home" is { resource: "${home.resource}" }, but no resource has that name`
    )
  }

  // Links in a group navigation.groups doesn't list go after the listed ones (FR-21)
  for (const link of config.navigation.links) {
    if (link.group && !config.navigation.groups.includes(link.group)) {
      add(
        'note',
        `the "${link.label}" link's group, ${link.group}, isn't in navigation.groups, so it comes after the listed groups`
      )
    }
  }
  return findings
}
