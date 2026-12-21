import { ConnectError } from '../../../connect/client'

/** How much of the plan's backup storage is used, or null when not linked. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.integrations')
  const client = await useConnect().linkedClient()
  if (!client) return null
  try {
    return await client.backupUsage()
  } catch (err) {
    throw createError({
      statusCode: 502,
      statusMessage: err instanceof ConnectError ? err.message : "Couldn't reach Connect.",
    })
  }
})
