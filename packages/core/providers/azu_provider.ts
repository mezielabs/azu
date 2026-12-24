import '../src/inertia_pages.ts'
import '@adonisjs/vite/vite_provider'
import { RuntimeException } from '@adonisjs/core/exceptions'
import type { ApplicationService } from '@adonisjs/core/types'
import { defineConfig } from '../src/define_config.ts'
import { registerRoutes } from '../src/routes.ts'
import { AdminInertiaMiddleware } from '../src/middleware/admin_inertia_middleware.ts'
import { AdminAccessMiddleware } from '../src/middleware/admin_access_middleware.ts'
import type { AzuConfig } from '../src/types.ts'
import { Azu } from '../src/azu.ts'
import { loadResources } from '../src/resources/loader.ts'
import { loadScreens } from '../src/screens/loader.ts'
import { assertHome } from '../src/screens/home.ts'
import { themeCss } from '../src/theme/palette.ts'
import { themeBootScript } from '../src/shared/theme.ts'

/**
 * Registers Azu with the host application: mounts the package's Edge
 * views under the `azu` disk, binds the `azu` service with its resource
 * registry, and mounts the admin routes under `config.path`, behind the
 * access gate.
 */
export default class AzuProvider {
  constructor(protected app: ApplicationService) {}

  /**
   * `config/azu.ts` is optional; without it Azu uses the defaults.
   */
  protected getConfig(): AzuConfig {
    return this.app.config.get<AzuConfig>('azu', defineConfig())
  }

  register() {
    this.app.container.singleton('azu', () => new Azu())
  }

  async boot() {
    const { default: edge } = await import('edge.js')
    edge.mount('azu', new URL('../resources/views', import.meta.url))
    const config = this.getConfig()
    // The palettes and boot script are fixed for the process, so build them once
    edge.global('azu', {
      entry: config.entry,
      appName: config.brand.name,
      themeCss: themeCss(config.brand.color),
      themeScript: themeBootScript(),
    })
  }

  /**
   * File and image fields store uploads with Drive, an optional peer.
   * Fail at boot, not on the first upload, when it isn't set up.
   */
  protected assertDriveForUploads(azu: Azu) {
    const uploads = azu.resources.all().flatMap((resource) =>
      resource
        .toSchema()
        .fields.filter((field) => field.kind === 'file' || field.kind === 'image')
        .map((field) => `${resource.name}.${field.name}`)
    )
    if (uploads.length > 0 && !this.app.container.hasBinding('drive.manager' as never)) {
      throw new RuntimeException(
        `Azu file and image fields (${uploads.join(', ')}) store uploads with Drive, which isn't set up. ` +
          'Install it with "node ace add @adonisjs/drive".'
      )
    }
  }

  /**
   * Autoloads resources from `resources.autoload` and screens from
   * `screens.autoload`, then mounts the routes. Those registered in
   * `start/azu.ts` join the same registries.
   */
  async start() {
    const router = await this.app.container.make('router')
    const azu = await this.app.container.make('azu')
    const config = this.getConfig()

    if (config.resources.autoload) {
      azu.register(...(await loadResources(this.app.makePath(config.resources.autoload))))
    }
    if (config.screens.autoload) {
      for (const { name, screen } of await loadScreens(
        this.app.makePath(config.screens.autoload)
      )) {
        azu.registerScreen(name, screen)
      }
    }

    this.assertDriveForUploads(azu)

    registerRoutes(router, config, azu, {
      adminInertia: new AdminInertiaMiddleware(this.app),
      access: new AdminAccessMiddleware(config),
    })
  }

  /**
   * A screen that can't work shows its error in the panel and nothing
   * else changes (#100), so say so in the log as well. Only for the web
   * server: `azu:doctor` reports them itself.
   */
  protected async logBrokenScreens(azu: Azu) {
    if (this.app.getEnvironment() !== 'web') return
    const broken = azu.screens.all().filter(({ screen }) => screen.problems.length > 0)
    if (broken.length === 0) return
    const logger = await this.app.container.make('logger')
    for (const { name, screen } of broken) {
      logger.error(
        { err: screen.cause, screen: name },
        `Azu can't open the "${name}" admin screen: ${screen.problems.join('; ')}`
      )
    }
  }

  /**
   * After `start/azu.ts` has run, so its screens count: log the ones
   * that can't open, and check that `home` names a registered screen or
   * resource (FR-22)
   */
  async ready() {
    const azu = await this.app.container.make('azu')
    await this.logBrokenScreens(azu)
    assertHome(this.getConfig(), azu)
  }
}
