import { eq } from 'drizzle-orm'
import { callRouter } from '@flytower/protocol/client'
import { parseSystemdTime } from '../routing/files'
import { Routing } from '../routing/service'
import { probeFits } from '../../shared/probe'
import { schema } from '../db'

let routing: Routing | undefined

/** The one hostname-routing service for this process (#76). */
export function useRouting(): Routing {
  routing ??= new Routing({
    db: useDb(),
    agent,
    router: (verb, params) =>
      callRouter(verb, params, { socketPath: useRuntimeConfig().routerSocket, timeoutMs: 10_000 }),
    writeProperties,
    statuses: () => useStatus().current(),
    brand: () => useBranding().settings().name,
    serverDir,
    since: async (name) => {
      const { active, since } = await agent('service.status', { server: name })
      return active === 'active' && since ? parseSystemdTime(since) : null
    },
    probe: (name) => {
      const report = useProbes().fresh(name)
      const at = useProbes().state(name)?.summary?.at
      return report && at !== undefined ? { at, proxy: report.hooks.proxy === 'ok' } : null
    },
    probeNext: (name) => {
      const row = useDb()
        .select({
          probe: schema.servers.probe,
          mcVersion: schema.servers.mcVersion,
          javaMajor: schema.servers.javaMajor,
        })
        .from(schema.servers)
        .where(eq(schema.servers.name, name))
        .get()
      return !!row && row.probe && probeFits(row.mcVersion, row.javaMajor)
    },
    fixPermissions: async (name) => {
      await agent('server.permissions', { name }, { timeoutMs: 120_000 })
    },
  })
  return routing
}
