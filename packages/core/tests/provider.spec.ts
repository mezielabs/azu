import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from '@japa/runner'
import type { FileSystem } from '@japa/file-system'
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
  preload: (app: ApplicationService) => void | Promise<void> = () => {}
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

  const app = ignitor.createApp('web')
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
