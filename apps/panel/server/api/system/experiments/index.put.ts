import { z } from 'zod'
import { setSetting } from '../../../settings'

const Body = z.object({ enabled: z.boolean() })

/**
 * Switches Experiments on or off. Turning it on needs a recent passkey check, since it offers
 * builds that haven't been reviewed for release. It can't be turned off while a test build runs:
 * going back comes first.
 */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.updates')
  const { enabled } = await readValidatedBody(event, Body.parse)
  const { user } = enabled ? await requireElevated(event) : await requireUserSession(event)
  if (!enabled && (await updateStatus()).experiment) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Go back from the test build first.',
    })
  }
  setSetting(useDb(), 'experiments', { enabled })
  audit(user.id, enabled ? 'update.experiments_on' : 'update.experiments_off', null)
  return { enabled }
})
