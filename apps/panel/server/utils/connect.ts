import { deriveSecret } from 'nuxt/server'
import { sealer } from '../backups/offsite'
import { schema } from '../db'
import { ConnectService } from '../connect/service'

let service: ConnectService | undefined

/** Flytower Connect for this process: off until someone links the panel. */
export function useConnect(): ConnectService {
  if (service) return service
  const seal = sealer(() => deriveSecret('flytower:connect'))
  const config = useRuntimeConfig()
  service = new ConnectService({
    db: useDb(),
    apiUrl: () => config.connectApi,
    version: () => config.version,
    seal: seal.seal,
    unseal: seal.unseal,
    onChange: (event, detail) => {
      if (event === 'linked') {
        useDb()
          .insert(schema.audit)
          .values({
            userId: detail?.by ?? null,
            action: 'connect.link',
            target: null,
            detail: { name: detail?.name },
          })
          .run()
      }
      // Recorded as Flytower's own doing: nobody here pressed anything.
      if (event === 'unlinked-elsewhere') {
        useDb()
          .insert(schema.audit)
          .values({ userId: null, action: 'connect.unlinked_elsewhere', target: null })
          .run()
      }
    },
  })
  return service
}
