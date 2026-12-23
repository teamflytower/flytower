/** Telemetry's switches and the last 10 sends, exactly as they went (#412). Owner only. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.telemetry')
  const t = useTelemetry()
  const s = t.settings()
  return {
    available: t.available(),
    usage: s.usage,
    errors: s.errors,
    hasId: !!s.id,
    log: t.log(),
  }
})
