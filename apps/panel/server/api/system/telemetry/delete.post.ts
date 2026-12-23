/** "Delete what was sent" (#412): Flytower deletes the error reports under this panel's id. */
export default defineEventHandler(async (event) => {
  const { session } = await requirePermission(event, 'system.telemetry')
  const t = useTelemetry()
  if (!t.available()) {
    throw createError({ statusCode: 404, statusMessage: "This build doesn't send telemetry." })
  }
  const { ok, status } = await t.deleteSent()
  if (!ok) {
    throw createError({
      statusCode: 502,
      statusMessage:
        status === null
          ? "Couldn't reach Flytower. Try again later."
          : `Flytower couldn't delete it (${status}). Try again later.`,
    })
  }
  audit(session.user.id, 'telemetry.deleted', null, {})
  return { ok: true }
})
