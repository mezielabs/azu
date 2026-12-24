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
import { homeMayNotHaveLoaded, homeProblem } from '../src/screens/home.ts'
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
    this.app.container.singleton(
      'azu',
      () => new Azu({ hasDrive: () => this.app.container.hasBinding('drive.manager' as never) })
    )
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

    registerRoutes(router, config, azu, {
      adminInertia: new AdminInertiaMiddleware(this.app),
      access: new AdminAccessMiddleware(config),
    })
  }

  /**
   * A screen (#100) or resource (#128) that can't work shows its error in
   * the panel and nothing else changes, so say so in the log as well.
   * Only for the web server: `azu:doctor` reports them itself.
   */
  protected async logBroken(azu: Azu) {
    if (this.app.getEnvironment() !== 'web') return
    const logger = await this.app.container.make('logger')
    for (const { name, screen } of azu.screens.all()) {
      if (screen.problems.length === 0) continue
      logger.error(
        { err: screen.cause, screen: name },
        `Azu can't open the "${name}" admin screen: ${screen.problems.join('; ')}`
      )
    }
    const logged = new Set<string>()
    for (const { name, problemDetails } of azu.resources.allBroken()) {
      for (const { message, cause } of problemDetails) {
        // Two that clash both have the message about it
        if (logged.has(message)) continue
        logged.add(message)
        logger.error(
          { err: cause, resource: name },
          `Azu can't open the "${name}" admin resource: ${message}`
        )
      }
    }
  }

  /**
   * After `start/azu.ts` has run, so its screens and resources count: log
   * the ones that can't open, and check that `home` names a registered
   * screen or resource (FR-22). Commands skip that, so `azu:doctor` can
   * report it with the rest.
   */
  async ready() {
    const azu = await this.app.container.make('azu')
    await this.logBroken(azu)
    if (this.app.getEnvironment() === 'console') return

    const config = this.getConfig()
    const problem = homeProblem(config, azu)
    if (!problem) return
    if (!homeMayNotHaveLoaded(config, azu)) throw new RuntimeException(problem)
    const logger = await this.app.container.make('logger')
    logger.error(`${problem}. It may be one whose file couldn't be loaded`)
  }
}
