import { schema } from '../db'
import { JavaSwitches } from '../java-switch'

let switches: JavaSwitches | undefined

/** The one tracker of servers waiting to switch to a newer Java, for this process. */
export function useJavaSwitches(): JavaSwitches {
  switches ??= new JavaSwitches({
    db: useDb(),
    prune: () => agent('runtime.prune', {}),
    servers: () =>
      useDb()
        .select({ name: schema.servers.name })
        .from(schema.servers)
        .all()
        .map((r) => r.name),
    changed: () => useUpdates().changed(),
  })
  return switches
}
