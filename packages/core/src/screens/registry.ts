import { Screen } from './define_screen.ts'

/** Screen names: the file name in kebab case, as in their URL */
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/**
 * The custom screens mounted in the admin panel, by name (FR-20).
 */
export class ScreenRegistry {
  #screens = new Map<string, Screen<any>>()

  /**
   * Registering the same screen under its name again is a no-op. A screen
   * that can't be registered as asked (two with one name, a name that
   * doesn't fit a URL, not a screen at all) is kept with the problem, and
   * shows it instead of opening. It never throws: this runs while the
   * app boots (#100).
   */
  register(name: string, screen: Screen<any>): this {
    if (!Screen.isScreen(screen)) {
      screen = Screen.broken({ label: name }, [
        `"${name}" isn't a screen: Azu can only register screens created with defineScreen()`,
      ])
    }
    const existing = this.#screens.get(name)
    if (existing === screen) return this
    if (existing) {
      // The first one's ability still decides who sees the message
      return this.#refuse(
        name,
        existing,
        `Two admin screens are named "${name}" ("${existing.options.label}" and "${screen.options.label}")`
      )
    }
    if (!NAME.test(name)) {
      return this.#refuse(
        name,
        screen,
        `"${name}" can't name a screen: use lowercase letters, digits and dashes, like sales-report`
      )
    }
    this.#screens.set(name, screen)
    return this
  }

  #refuse(name: string, screen: Screen<any>, problem: string): this {
    this.#screens.set(
      name,
      Screen.broken(screen.options, [...screen.problems, problem], screen.cause)
    )
    return this
  }

  get(name: string): Screen<any> | undefined {
    return this.#screens.get(name)
  }

  has(name: string): boolean {
    return this.#screens.has(name)
  }

  all(): { name: string; screen: Screen<any> }[] {
    return [...this.#screens].map(([name, screen]) => ({ name, screen }))
  }
}
