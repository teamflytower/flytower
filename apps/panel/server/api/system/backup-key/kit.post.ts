import { offsiteHttp } from '../../../backups/offsite-http'

/**
 * The recovery kit: the private key that opens encrypted off-site copies, as a text file.
 * Needs a fresh passkey check. POST, so a link or prefetch can never fetch it.
 */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.integrations')
  const { user } = await requireElevated(event)
  const text = await offsiteHttp(() => useBackupKeys().kit(useBranding().settings().name))
  audit(user.id, 'backup.key.kit', null)
  setResponseHeaders(event, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'private, no-store',
    'referrer-policy': 'no-referrer',
  })
  return text
})
