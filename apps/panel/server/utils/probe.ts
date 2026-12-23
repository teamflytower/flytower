import { subscribeAgent } from '@flytower/protocol/client'
import { schema } from '../db'
import { ProbeWatcher } from '../metrics/probe'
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
