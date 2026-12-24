import { z } from 'zod'

const Body = z.object({ usage: z.boolean().optional(), errors: z.boolean().optional() }).strict()

/** Switches usage statistics or error reports on or off (#412). */
export default defineEventHandler(async (event) => {
  const { session } = await requirePermission(event, 'system.telemetry')
  const t = useTelemetry()
  if (!t.available()) {
    throw createError({ statusCode: 404, statusMessage: "This build doesn't send telemetry." })
  }
  const change = await readValidatedBody(event, Body.parse)
  const s = t.set(change)
  audit(session.user.id, 'telemetry.changed', null, { usage: s.usage, errors: s.errors })
  return { usage: s.usage, errors: s.errors, hasId: !!s.id }
})
