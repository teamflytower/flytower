/**
 * "See what's sent" (#412): the usage summary as it would go now, and the errors waiting for
 * the next send. Nothing is sent from here.
 */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.telemetry')
  const t = useTelemetry()
  return { usage: await t.previewUsage(), errors: t.pendingErrors() }
})
