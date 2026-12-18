/**
 * A list of providers of one kind, by id: notification senders, DNS helpers, content sources
 * and so on. Built-in providers register here at start-up, and later plugins will register
 * into the same lists, so callers never name a provider in code.
 */
export class RegistryError extends Error {}

export class Registry<T extends { readonly id: string }> {
  readonly #items = new Map<string, T>()

  /** `what` names the kind in errors, like "notification sender". */
  constructor(readonly what: string) {}

  /** Adds a provider; an id can only be used once. */
  register(item: T): T {
    if (this.#items.has(item.id)) {
      throw new RegistryError(`There is already a ${this.what} called "${item.id}".`)
    }
    this.#items.set(item.id, item)
    return item
  }

  /** The provider with this id; throws if there isn't one. */
  get(id: string): T {
    const item = this.#items.get(id)
    if (!item) throw new RegistryError(`There is no ${this.what} called "${id}".`)
    return item
  }

  has(id: string): boolean {
    return this.#items.has(id)
  }

  /** Every provider, in the order they were registered. */
  list(): T[] {
    return [...this.#items.values()]
  }

  ids(): string[] {
    return [...this.#items.keys()]
  }
}
