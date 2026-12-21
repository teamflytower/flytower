import { z } from 'zod'
import { SAVED_ID } from '../../../shared/starters'

const Params = z.object({ id: z.string().regex(SAVED_ID) })

/** Deletes a saved starter. Servers made from it are not touched. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'servers.create')
  const { user } = await requireUser(event)
  const { id } = await getValidatedRouterParams(event, Params.parse)
  if (!useSavedStarters().remove(id)) {
    throw createError({ statusCode: 404, statusMessage: 'No such starter.' })
  }
  audit(user.id, 'starter.delete', id)
  return { ok: true }
})
