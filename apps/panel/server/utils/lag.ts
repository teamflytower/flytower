import { eq } from 'drizzle-orm'
import { schema } from '../db'
import { LagWatcher } from '../metrics/lag'
import { lagAlertsOf } from '../../shared/lag-alerts'

let watcher: LagWatcher | undefined

/** The one lag watcher for this process, fed by every server's flytower-probe (#422). */
export function useLagWatcher(): LagWatcher {
  if (watcher) return watcher
  const w = new LagWatcher({
    notify: useNotify(),
    settings: (server) => {
      const row = useDb()
        .select({ lagAlerts: schema.servers.lagAlerts })
        .from(schema.servers)
        .where(eq(schema.servers.name, server))
        .get()
      return row ? lagAlertsOf(row.lagAlerts) : null
    },
    audit: (action, server, detail) => {
      useDb()
        .insert(schema.audit)
        .values({ action, target: server, detail: detail as Record<string, unknown> })
        .run()
    },
  })
  useProbes().onReport((server, event) => w.take(server, event))
  watcher = w
  return w
}
