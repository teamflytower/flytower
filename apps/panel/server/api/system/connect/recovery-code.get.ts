/**
 * The recovery code that takes this box back in Connect after a rebuild. Shown only after a
 * recent passkey check, and never to API keys.
 */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.integrations')
  await requirePerson(event)
  const { user } = await requireElevated(event)
  const code = await useConnect()
    .recoveryCode()
    .catch((err: Error) => {
      throw createError({ statusCode: 503, statusMessage: err.message })
    })
  if (!code) throw createError({ statusCode: 404, statusMessage: 'This panel is not linked.' })
  audit(user.id, 'connect.recovery_code', null)
  return { code }
})
