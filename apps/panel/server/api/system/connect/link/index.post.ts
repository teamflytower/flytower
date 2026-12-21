import { ConnectError } from '../../../../connect/client'

/** Starts linking: Connect gives a code to approve in the owner's Connect account. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.integrations')
  const { user } = await requireElevated(event)
  try {
    return await useConnect().startLink(user.id)
  } catch (err) {
    if (err instanceof ConnectError) {
      throw createError({ statusCode: err.status === 409 ? 409 : 502, statusMessage: err.message })
    }
    throw createError({ statusCode: 502, statusMessage: "Couldn't reach Connect." })
  }
})
