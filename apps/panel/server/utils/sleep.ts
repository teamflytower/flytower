import { eq } from 'drizzle-orm'
import { subscribeRouter, type AgentSubscription } from '@flytower/protocol/client'
import { Sleeper } from '../sleep/sleeper'
import { isRouted } from '../routing/table'
import { schema } from '../db'

let sleeper: Sleeper | undefined
let wakes: AgentSubscription | undefined

/** The one sleep-when-empty service for this process (#385). */
export function useSleeper(): Sleeper {
  sleeper ??= new Sleeper({
    servers: () =>
      useDb()
        .select({
          name: schema.servers.name,
          sleepAfter: schema.servers.sleepAfter,
          asleepSince: schema.servers.asleepSince,
        })
        .from(schema.servers)
        .all(),
    wakeable: (name) => {
      const row = useDb()
        .select({ hostname: schema.servers.hostname })
        .from(schema.servers)
        .where(eq(schema.servers.name, name))
        .get()
      return !!row && isRouted(useRouting().settings(), row)
    },
    status: async (name) => (await useStatus().current())[name],
    players: async (name) => (await useRoster().view(name, true)).players?.length ?? null,
    stop: (name) => powerServer(name, 'stop'),
    start: (name) => powerServer(name, 'start'),
    setAsleep: (name, since) =>
      void useDb()
        .update(schema.servers)
        .set({ asleepSince: since })
        .where(eq(schema.servers.name, name))
        .run(),
    changed: () => {
      useRouting().sync()
      useJobs().bus.publish('sleep', sleepView())
    },
    audit: (name, action, detail) =>
      void useDb()
        .insert(schema.audit)
        .values({ action, target: name, detail: detail as Record<string, unknown> | undefined })
        .run(),
    log: (message) => console.error(message),
  })
  return sleeper
}

/** Which servers are asleep, for the `sleep` topic. */
export function sleepView(): Record<string, true> {
  return Object.fromEntries(
    useSleeper()
      .asleep()
      .map((name) => [name, true as const]),
  )
}

/**
 * Follows the router's wakes while routing is on, and wakes the server each names. A router
 * from before sleeping servers refuses, and nothing more is asked of it until the next sync.
 */
export function followWakes() {
  if (!useRouting().settings().enabled) {
    wakes?.close()
    wakes = undefined
    return
  }
  if (wakes) return
  const sleeper = useSleeper()
  wakes = subscribeRouter(
    'wakes.follow',
    {},
    {
      // The ones that came while the panel wasn't listening, too.
      onStart: (r) => r.recent.forEach((w) => void sleeper.wake(w.server)),
      onEvent: (w) => void sleeper.wake(w.server),
      onEnd: () => (wakes = undefined),
    },
    { socketPath: useRuntimeConfig().routerSocket },
  )
}

export function stopFollowingWakes() {
  wakes?.close()
  wakes = undefined
}
