import { z } from 'zod'
import { setSetting } from '../../settings'

const Body = z.object({ offered: z.boolean() })

/**
 * Switches Report a problem's routes to Flytower and GitHub on or off (#411). Off, people can
 * still tell an admin.
 */
export default defineEventHandler(async (event) => {
  const { session } = await requirePermission(event, 'system.feedback')
  const { offered } = await readValidatedBody(event, Body.parse)
  setSetting(useDb(), 'feedback.offered', offered)
  audit(session.user.id, 'feedback.offered', null, { offered })
  return { offered }
})
