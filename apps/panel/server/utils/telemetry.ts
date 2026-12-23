import { cpus, totalmem } from 'node:os'
import { schema } from '../db'
import { Scrubber } from '../feedback/scrub'
import { TelemetryService } from '../telemetry/service'
import { usageFacts } from '../telemetry/usage'

let service: TelemetryService | undefined

async function osRelease(): Promise<string | null> {
  try {
    return await Bun.file('/etc/os-release').text()
  } catch {
    return null
  }
}

/** Everything the panel knows that could name someone, for scrubbing error text. */
function scrubber(): Scrubber {
  const db = useDb()
  const servers = db
    .select({
      name: schema.servers.name,
      displayName: schema.servers.displayName,
      hostname: schema.servers.hostname,
    })
    .from(schema.servers)
    .all()
  return new Scrubber({
    domains: [useRuntimeConfig().rpId, ...servers.map((s) => s.hostname)].filter(
      (d): d is string => !!d,
    ),
    servers,
    people: db
      .select({ name: schema.users.name })
      .from(schema.users)
      .all()
      .map((u) => u.name),
    players: db
      .selectDistinct({ name: schema.playerNames.name, uuid: schema.playerNames.uuid })
      .from(schema.playerNames)
      .all(),
  })
}

/** The panel's one telemetry service (#412). */
export function useTelemetry(): TelemetryService {
  service ??= new TelemetryService({
    db: useDb(),
    url: () => String(useRuntimeConfig().telemetryUrl ?? ''),
    version: () => useRuntimeConfig().version || '0.0.0-dev',
    usage: async () => {
      const [hello, release] = await Promise.all([agentHello(), osRelease()])
      return usageFacts(useDb(), {
        version: useRuntimeConfig().version || '0.0.0-dev',
        agent: hello?.version ?? null,
        osRelease: release,
        arch: process.arch,
        cores: cpus().length,
        memoryBytes: totalmem(),
        now: Date.now(),
      })
    },
    scrub: (texts) => {
      const s = scrubber()
      return texts.map((t) => (t ? s.scrub(t) : t))
    },
  })
  return service
}
