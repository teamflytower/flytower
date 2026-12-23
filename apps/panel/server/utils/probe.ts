import { subscribeAgent } from '@flytower/protocol/client'
import { eq } from 'drizzle-orm'
import { schema } from '../db'
import { FRESH_MS, ProbeWatcher } from '../metrics/probe'
import { probeFits } from '../../shared/probe'

let watcher: ProbeWatcher | undefined

/** The one flytower-probe watcher for this process. */
export function useProbes(): ProbeWatcher {
  if (!watcher) {
    watcher = new ProbeWatcher(async (server, h) => {
      const hello = await agentHello()
      if (!hello?.subscriptions.includes('probe.follow')) return null
      return subscribeAgent(
        'probe.follow',
        { server },
        { onEvent: h.onEvent, onEnd: h.onEnd },
        { socketPath: useRuntimeConfig().agentSocket },
      )
    })
    // Once only: this is called on every metrics sample.
    watcher.onProfile((server, event) => useProfiles().take(server, event))
    // For the performance page's live figures.
    watcher.onReport((server) => {
      const found = useDb()
        .select()
        .from(schema.servers)
        .where(eq(schema.servers.name, server))
        .get()
      if (found) useJobs().bus.publish(`probe:${server}`, probeView(found))
    })
  }
  return watcher
}

/** Servers whose probe is on and can load: the ones worth listening to. */
export function probedServers(): { name: string }[] {
  return useDb()
    .select({
      name: schema.servers.name,
      probe: schema.servers.probe,
      mcVersion: schema.servers.mcVersion,
      javaMajor: schema.servers.javaMajor,
    })
    .from(schema.servers)
    .all()
    .filter((s) => s.probe && probeFits(s.mcVersion, s.javaMajor))
}

/** Listens to every probed server's probe, starting and stopping as servers come and go. */
export function syncProbes() {
  useProbes().watch(probedServers().map((s) => s.name))
}

/**
 * A server's flytower-probe: whether it's on, whether this server can load it, and what it
 * said lately. `live` is false when there's no current summary, so tick times come from the
 * console instead; `reason` says why when the panel can tell.
 */
export function probeView(server: {
  name: string
  probe: boolean
  mcVersion: string
  javaMajor: number
}) {
  const fits = probeFits(server.mcVersion, server.javaMajor)
  const state = useProbes().state(server.name)
  const summary = state?.summary ?? null
  const live = !!summary && Date.now() - summary.at <= FRESH_MS
  const broken = summary
    ? Object.entries(summary.report.hooks).find(([, v]) => v !== 'ok' && v !== 'waiting')
    : undefined
  const reason = !server.probe
    ? 'Turned off'
    : !fits
      ? 'Needs Minecraft 26.1 or later'
      : broken
        ? `The ${broken[0]} hook: ${broken[1]}`
        : live
          ? null
          : 'No report yet. It starts with the server.'
  return {
    on: server.probe,
    fits,
    live,
    reason,
    summary: live ? summary!.report : null,
    spikes: state?.spikes ?? [],
  }
}

export type ProbeView = ReturnType<typeof probeView>
