import { z } from 'zod'
import { offsiteHttp } from '../../../backups/offsite-http'

const Params = z.object({ id: z.coerce.number().int() })
const Body = z.object({ encrypt: z.boolean() })

/** Switches encryption on or off for a target's new copies. Needs a fresh passkey check. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.integrations')
  const { user } = await requireElevated(event)
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const { encrypt } = await readValidatedBody(event, Body.parse)
  const out = await offsiteHttp(() => useOffsite().setEncrypt(id, encrypt))
  audit(user.id, 'backup.target.encrypt', null, { name: out.name, encrypt })
  return out
})
