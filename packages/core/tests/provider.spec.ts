import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { FileSystem } from '@japa/file-system'
import { IgnitorFactory } from '@adonisjs/core/factories'
import type { ApplicationService } from '@adonisjs/core/types'
import type { LucidModel } from '@adonisjs/lucid/types/model'
import { defineConfig } from '../src/define_config.ts'
import type { AzuConfigInput } from '../src/types.ts'

const definer = new URL('../src/resources/define_resource.ts', import.meta.url).href
const screenDefiner = new URL('../src/screens/define_screen.ts', import.meta.url).href

/** A screen file, with a stand-in ability */
const screenFile = (label: string) =>
  `import { defineScreen } from '${screenDefiner}'\nexport default defineScreen({ label: '${label}', ability: { execute() {} } as any, component: 'Report' })\n`

/** A screen file whose progress widget has no goal(), as in #100 */
const brokenWidgetFile = `import { defineScreen } from '${screenDefiner}'
import { metric } from '${new URL('../src/widgets/metrics.ts', import.meta.url).href}'
import products from '../resources/product_resource.ts'
export default defineScreen({
  label: 'Overview',
  ability: { execute() {} } as any,
  widgets: [metric.progress('Signups this week').count(products as any) as any],
})
`

const builders = new URL('../index.ts', import.meta.url).href

/** A resource file on a stand-in model, with `options` as source */
const resourceFile = (name: string, options = '') =>
  `import { action, defineResource, field, filter } from '${builders}'
void [action, field, filter]
export default defineResource({ name: '${name}' } as any, { policy: class {}, ${options} } as any)
`

/** Serves the booted app over HTTP and requests `path` */
async function request(app: ApplicationService, path: string) {
  const server = await app.container.make('server')
  await server.boot()
  const http = createServer(server.handle.bind(server))
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  try {
    const { port } = http.address() as AddressInfo
    const response = await fetch(`http://127.0.0.1:${port}${path}`)
    return { status: response.status, body: await response.text() }
  } finally {
    http.closeAllConnections()
    await new Promise((resolve) => http.close(resolve))
  }
}

/**
 * Boots a real app with AzuProvider, runs its start hook, and returns
 * the `azu` service.
 */
async function bootApp(
  fs: FileSystem,
  admin: AzuConfigInput,
  preload: (app: ApplicationService) => void | Promise<void> = () => {},
  environment: 'web' | 'console' = 'web'
) {
  await fs.create(
    'app/admin/resources/product_resource.ts',
    `import { defineResource } from '${definer}'\nexport default defineResource({ name: 'Product' } as any, { policy: class {} })\n`
  )

  const ignitor = new IgnitorFactory()
    .withCoreProviders()
    .withCoreConfig()
    .merge({
      config: { azu: defineConfig(admin) },
      rcFileContents: {
        providers: [() => import('../providers/azu_provider.ts')],
      },
    })
    .create(fs.baseUrl, { importer: (filePath) => import(filePath) })

  const app = ignitor.createApp(environment)
  await app.init()
  await app.boot()
  await app.start(() => preload(app))
  return { app, azu: await app.container.make('azu') }
}

test.group('AzuProvider resource discovery (FR-03)', (group) => {
  group.each.timeout(30_000)

  test('autoloads resources from app/admin/resources', async ({ assert, fs }) => {
    const { app, azu } = await bootApp(fs, {})

    assert.deepEqual(
      azu.resources.all().map((resource) => resource.name),
      ['products']
    )
    await app.terminate()
  })

  test('with autoload off, loads nothing and takes explicit registrations', async ({
    assert,
    fs,
  }) => {
    const { app, azu } = await bootApp(fs, { resources: { autoload: false } })
    assert.deepEqual(azu.resources.all(), [])

    // What start/azu.ts does, through the public service
    const { default: service } = await import('../services/main.ts')
    const { defineResource } = await import('../src/resources/define_resource.ts')
    service.register(
      defineResource({ name: 'Order' } as unknown as LucidModel, { policy: class {} } as never)
    )

    assert.strictEqual(service, azu)
    assert.deepEqual(
      azu.resources.all().map((resource) => resource.name),
      ['orders']
    )
    await app.terminate()
  })
})

test.group('AzuProvider screens and home (FR-20, FR-22)', (group) => {
  group.each.timeout(30_000)

  test('autoloads screens from app/admin/screens, named after their files', async ({
    assert,
    fs,
  }) => {
    await fs.create('app/admin/screens/sales_report.ts', screenFile('Sales report'))
    const { app, azu } = await bootApp(fs, { home: 'sales-report' })
    assert.deepEqual(
      azu.screens.all().map((entry) => entry.name),
      ['sales-report']
    )
    await app.terminate()
  })

  test("two screens with one name don't stop the boot; the screen says so", async ({
    assert,
    fs,
  }) => {
    await fs.create('app/admin/screens/sales_report.ts', screenFile('Sales report'))
    await fs.create('app/admin/screens/sales-report.ts', screenFile('Sales'))
    const { app, azu } = await bootApp(fs, {})
    assert.match(
      azu.screens.get('sales-report')!.problems[0],
      /Two admin screens are named "sales-report"/
    )
    await app.terminate()
  })

  test('a home naming no screen or resource is a boot error', async ({ assert, fs }) => {
    await assert.rejects(
      () => bootApp(fs, { home: 'nowhere' }),
      /"home" in config\/azu.ts is "nowhere", but no screen has that name/
    )
    await assert.rejects(
      () => bootApp(fs, { home: { resource: 'invoices' } }),
      /\{ resource: "invoices" \}, but no resource has that name/
    )
  })
})

test.group('A misconfigured screen or widget stays in the panel (#100)', (group) => {
  group.each.timeout(30_000)

  /** The app's own page, as start/routes.ts would add it */
  const publicRoute = async (app: ApplicationService) => {
    const router = await app.container.make('router')
    router.get('/', () => 'the public site')
  }

  test('an autoloaded screen with a broken widget: the app boots and serves its routes', async ({
    assert,
    fs,
  }) => {
    await fs.create('app/admin/screens/overview.ts', brokenWidgetFile)
    await fs.create('app/admin/screens/crash.ts', 'throw new Error("this file fails")')
    await fs.create('app/admin/screens/sales_report.ts', screenFile('Sales report'))
    // As the home screen too, the one most likely to be broken this way
    const { app, azu } = await bootApp(fs, { home: 'overview' }, publicRoute)

    assert.deepEqual(await request(app, '/'), { status: 200, body: 'the public site' })
    assert.deepEqual(
      azu.screens.all().map(({ name, screen }) => [name, screen.problems.length > 0]),
      [
        ['crash', true],
        ['overview', true],
        ['sales-report', false],
      ]
    )
    assert.match(
      azu.screens.get('overview')!.problems.join(),
      /"Signups this week" widget needs goal\(\)/
    )
    await app.terminate()
  })

  test('the same screen registered from start/azu.ts', async ({ assert, fs }) => {
    await fs.create('app/admin/screens/overview.ts', brokenWidgetFile)
    const { app, azu } = await bootApp(fs, { screens: { autoload: false } }, async (booting) => {
      await publicRoute(booting)
      const module = await import(new URL('app/admin/screens/overview.ts', fs.baseUrl).href)
      const service = await booting.container.make('azu')
      service.registerScreen('overview', module.default)
      service.registerScreen('Not A Name', module.default)
    })

    const home = await request(app, '/')
    assert.equal(home.status, 200)
    assert.isNotEmpty(azu.screens.get('overview')!.problems)
    assert.match(azu.screens.get('Not A Name')!.problems.join(), /can't name a screen/)
    await app.terminate()
  })

  test('the log names the screen and what to fix', async ({ assert, fs }) => {
    await fs.create('app/admin/screens/overview.ts', brokenWidgetFile)
    const errors: string[] = []
    const { app } = await bootApp(fs, {}, async (booting) => {
      const logger = await booting.container.make('logger')
      logger.error = ((...args: unknown[]) => errors.push(String(args.at(-1)))) as never
    })
    assert.lengthOf(errors, 1)
    assert.match(errors[0], /can't open the "overview" admin screen: .*needs goal\(\)/)
    await app.terminate()
  })
})

/** Each mistake in #128, as a resource file, and what its page says */
const MISTAKES: Record<string, { file: string; name: string; problem: RegExp }> = {
  "a file that doesn't export a resource": {
    file: 'export default { nope: true }\n',
    name: 'widgets',
    problem: /widget_resource\.ts must export a resource as its default/,
  },
  'a file that throws on import': {
    file: `throw new Error('password=hunter2')\n`,
    name: 'widgets',
    problem: /^widget_resource\.ts couldn't be loaded$/,
  },
  'an action named delete': {
    file: resourceFile('Widget', `actions: [action.row('delete').handle(() => {})]`),
    name: 'widgets',
    problem: /action named "delete"/,
  },
  'two filters with the same name': {
    file: resourceFile('Widget', `filters: [filter.boolean('a'), filter.boolean('a')]`),
    name: 'widgets',
    problem: /two filters named "a"/,
  },
  'a filter named after a list parameter': {
    file: resourceFile('Widget', `filters: [filter.custom('Sort', () => {})]`),
    name: 'widgets',
    problem: /filter named "sort", which the list uses/,
  },
  'two resources with the same name': {
    file: resourceFile('Product'),
    name: 'products',
    problem: /Two admin resources are named "products" \(Product and Product\)/,
  },
  'an image field without Drive': {
    file: resourceFile('Widget', `fields: [field.image('photo')]`),
    name: 'widgets',
    problem: /\("photo"\), which store uploads with Drive, and Drive isn't set up/,
  },
}

test.group('A misconfigured resource stays in the panel (#128)', (group) => {
  group.each.timeout(30_000)

  // A folder per app: Node caches an imported file by its path, so a second
  // test's files would otherwise be the first one's
  let apps = 0
  const appFolder = (fs: FileSystem) => new FileSystem(join(fs.basePath, `app${++apps}`))

  const publicRoute = async (app: ApplicationService) => {
    const router = await app.container.make('router')
    router.get('/', () => 'the public site')
  }

  for (const [mistake, { file, name, problem }] of Object.entries(MISTAKES)) {
    test(`autoloaded: ${mistake}`, async ({ assert, fs: root }) => {
      const fs = appFolder(root)
      await fs.create('app/admin/resources/widget_resource.ts', file)
      await fs.create('app/admin/resources/order_resource.ts', resourceFile('Order'))
      // As the home too, the worst place for it
      const { app, azu } = await bootApp(fs, { home: { resource: name } }, publicRoute)

      assert.deepEqual(await request(app, '/'), { status: 200, body: 'the public site' })
      const working = azu.resources.all().map((resource) => resource.name)
      assert.notInclude(working, name)
      assert.include(working, 'orders')
      assert.isUndefined(azu.resources.get(name))
      const problems = azu.resources.brokenNamed(name).flatMap((resource) => resource.problems)
      assert.match(problems.join('\n').split('\n')[0], problem)
      assert.notMatch(problems.join(), /hunter2/)
      await app.terminate()
    })
  }

  test('registered from start/azu.ts: every mistake at once', async ({ assert, fs: root }) => {
    const fs = appFolder(root)
    const definitions = Object.entries(MISTAKES).filter(([mistake]) => !mistake.includes('file'))
    for (const [index, [, { file }]] of definitions.entries()) {
      // One model name each, so only the last pair clashes
      const own = file.includes("'Product'") ? file : file.replace("'Widget'", `'Widget${index}'`)
      await fs.create(`resources/widget${index}.ts`, own)
    }
    const { app, azu } = await bootApp(fs, {}, async (booting) => {
      await publicRoute(booting)
      const service = await booting.container.make('azu')
      for (const index of definitions.keys()) {
        const module = await import(new URL(`resources/widget${index}.ts`, fs.baseUrl).href)
        service.register(module.default)
      }
      service.register({ name: 'not a resource' } as never)
    })

    assert.deepEqual(await request(app, '/'), { status: 200, body: 'the public site' })
    assert.deepEqual(azu.resources.all(), [])
    const problems = azu.resources.allBroken().flatMap((resource) => resource.problems)
    for (const [mistake, { problem }] of definitions) {
      assert.isTrue(
        problems.some((message) => problem.test(message)),
        mistake
      )
    }
    assert.isTrue(problems.some((message) => /only register resources created/.test(message)))
    await app.terminate()
  })

  test('the log has every problem, with the error a file threw', async ({ assert, fs: root }) => {
    const fs = appFolder(root)
    await fs.create('app/admin/resources/tag_resource.ts', `throw new Error('password=hunter2')\n`)
    await fs.create('app/admin/resources/product_again.ts', resourceFile('Product'))
    await fs.create(
      'app/admin/resources/widget_resource.ts',
      resourceFile(
        'Widget',
        `actions: [action.row('delete').handle(() => {})], fields: [field.file('manual')]`
      )
    )
    const errors: [{ err?: Error; resource?: string }, string][] = []
    const { app } = await bootApp(fs, {}, async (booting) => {
      const logger = await booting.container.make('logger')
      logger.error = ((...args: unknown[]) => errors.push(args as never)) as never
    })
    // Two that clash are one line
    assert.sameMembers(
      errors.map(([{ resource }]) => resource),
      ['products', 'tags', 'widgets', 'widgets']
    )
    const [details, message] = errors.find(([{ resource }]) => resource === 'tags')!
    assert.match(
      message,
      /can't open the "tags" admin resource: tag_resource\.ts couldn't be loaded/
    )
    assert.equal(details.err?.message, 'password=hunter2')
    await app.terminate()
  })

  test("a home that may be in a file that didn't load is logged, not thrown", async ({
    assert,
    fs: root,
  }) => {
    const fs = appFolder(root)
    await fs.create('app/admin/resources/shop_things.ts', `throw new Error('no')\n`)
    const errors: string[] = []
    const { app } = await bootApp(fs, { home: { resource: 'invoices' } }, async (booting) => {
      const logger = await booting.container.make('logger')
      logger.error = ((...args: unknown[]) => errors.push(String(args.at(-1)))) as never
    })
    assert.match(
      errors.join('\n'),
      /resource: "invoices" \}, but no resource has that name\. It may/
    )
    await app.terminate()
  })

  test('a command starts with a home that names nothing, so doctor can report it', async ({
    assert,
    fs: root,
  }) => {
    const fs = appFolder(root)
    const { app } = await bootApp(fs, { home: 'nowhere' }, () => {}, 'console')
    assert.isTrue(app.isReady)
    await app.terminate()
  })

  test('config/azu.ts mistakes still stop the boot', async ({ assert, fs: root }) => {
    const fs = appFolder(root)
    await assert.rejects(
      async () => bootApp(fs, { perPage: 7 as never }),
      /"perPage" in config\/azu\.ts must be/
    )
  })
})
