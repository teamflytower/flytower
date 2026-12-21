import { offsiteHttp } from '../../../backups/offsite-http'

/**
 * The recovery kit: the private key that opens encrypted off-site copies, as a text file.
 * Needs a fresh passkey check. POST, so a link or prefetch can never fetch it.
 */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.integrations')
  // The private key: a person with a passkey, never an API key.
  await requirePerson(event)
  const { user } = await requireElevated(event)
  // A kit with a Connect code that Connect doesn't have yet would fail after a rebuild.
  const connectCode = await useConnect()
    .recoveryCode()
    .catch((err: Error) => {
      throw createError({ statusCode: 503, statusMessage: err.message })
    })
  const text = await offsiteHttp(() =>
    useBackupKeys().kit(useBranding().settings().name, connectCode),
  )
  audit(user.id, 'backup.key.kit', null)
  setResponseHeaders(event, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'private, no-store',
    'referrer-policy': 'no-referrer',
  })
  return text
})
