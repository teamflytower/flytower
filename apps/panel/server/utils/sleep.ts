import { eq } from 'drizzle-orm'
import { subscribeRouter, type AgentSubscription } from '@flytower/protocol/client'
import { Sleeper } from '../sleep/sleeper'
import { isRouted } from '../routing/table'
import { schema } from '../db'

let sleeper: Sleeper | undefined
let wakes: AgentSubscription | undefined
let retry: ReturnType<typeof setTimeout> | undefined
const RETRY_FIRST_MS = 30_000
const RETRY_MAX_MS = 10 * 60_000
let retryMs = RETRY_FIRST_MS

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
 * Follows the router's wakes while routing is on, and wakes the server each names. If the
 * router refuses (one from before sleeping servers, still running just after an update) or
 * the subscription ends, it asks again later, waiting longer each time up to ten minutes.
 */
export function followWakes() {
  clearTimeout(retry)
  retry = undefined
  if (!useRouting().settings().enabled) {
    wakes?.close()
    wakes = undefined
    retryMs = RETRY_FIRST_MS
    return
  }
  if (wakes) return
  const sleeper = useSleeper()
  wakes = subscribeRouter(
    'wakes.follow',
    {},
    {
      onStart: (r) => {
        retryMs = RETRY_FIRST_MS
        // The ones that came while the panel wasn't listening, too.
        r.recent.forEach((w) => void sleeper.wake(w.server))
      },
      onEvent: (w) => void sleeper.wake(w.server),
      onEnd: () => {
        wakes = undefined
        retry = setTimeout(followWakes, retryMs)
        retryMs = Math.min(retryMs * 2, RETRY_MAX_MS)
      },
    },
    { socketPath: useRuntimeConfig().routerSocket },
  )
}

export function stopFollowingWakes() {
  clearTimeout(retry)
  retry = undefined
  wakes?.close()
  wakes = undefined
}
