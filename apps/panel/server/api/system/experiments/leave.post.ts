/**
 * Goes back from a test build to the newest release on the chosen channel. The agent puts the
 * database back as it was before the first test build, so changes made since are lost. Needs a
 * recent passkey check.
 */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.updates')
  const { user } = await requireElevated(event)
  const { backTo, running } = await experimentsStatus(true)
  if (!running) throw createError({ statusCode: 409, statusMessage: 'No test build is running.' })
  if (!backTo.version) {
    throw createError({
      statusCode: 502,
      statusMessage: `Couldn't find a release on the ${backTo.channel} channel to go back to.`,
    })
  }
  try {
    await agent('update.leave', { version: backTo.version }, { timeoutMs: 10 * 60_000 })
  } catch (err) {
    throw createError({ statusCode: 502, statusMessage: (err as Error).message })
  }
  audit(user.id, 'update.leave', running.build, { version: backTo.version })
  return { started: true, version: backTo.version }
})
