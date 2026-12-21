import { z } from 'zod'
import { offsiteHttp } from '../../../../backups/offsite-http'

/** Lists copies in a target that this panel doesn't know yet, such as a rebuilt machine's. */
export default defineEventHandler(async (event) => {
  const { session } = await requirePermission(event, 'system.integrations')
  const { id } = await getValidatedRouterParams(
    event,
    z.object({ id: z.coerce.number().int().positive() }).parse,
  )
  const result = await offsiteHttp(() => useOffsite().discover(id))
  if (result.added) {
    audit(session.user.id, 'backup.target.discover', null, {
      name: useOffsite().target(id).name,
      ...result,
    })
  }
  return result
})
