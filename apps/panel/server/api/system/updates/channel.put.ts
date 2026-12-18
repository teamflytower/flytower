import { z } from 'zod'
import { setSetting } from '../../../settings'

const Body = z.object({ channel: z.enum(['stable', 'beta']) })

/**
 * Chooses which releases are offered. Nothing is installed, so no passkey check here:
 * installing an update still asks for one.
 */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.updates')
  const { user } = await requireUserSession(event)
  const { channel } = await readValidatedBody(event, Body.parse)
  // Going back from a test build goes to this channel, and puts the database back as it was:
  // a choice made now would be undone.
  if ((await updateStatus()).experiment) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Go back from the test build before changing the channel.',
    })
  }
  setSetting(useDb(), 'update.channel', channel)
  audit(user.id, 'update.channel', null, { channel })
  return { channel }
})
