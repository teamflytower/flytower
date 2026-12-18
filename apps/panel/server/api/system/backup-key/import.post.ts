import { z } from 'zod'
import { offsiteHttp } from '../../../backups/offsite-http'

const Body = z.object({ kit: z.string().min(1).max(20_000) })

/**
 * Takes the backup key from a recovery kit, so a rebuilt panel can read old copies. Only while
 * there is no key. Needs a fresh passkey check.
 */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.integrations')
  // The private key: a person with a passkey, never an API key.
  await requirePerson(event)
  const { user } = await requireElevated(event)
  const { kit } = await readValidatedBody(event, Body.parse)
  const key = await offsiteHttp(() => useBackupKeys().import(kit))
  audit(user.id, 'backup.key.import', null)
  return { key }
})
