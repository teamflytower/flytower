import { z } from 'zod'
import { SAVED_ID } from '../../../shared/starters'

const Params = z.object({ id: z.string().regex(SAVED_ID) })
const Body = z.object({
  title: z.string().trim().min(1).max(40),
  description: z.string().trim().min(1).max(80),
})

/** Renames a saved starter. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'servers.create')
  const { user } = await requireUser(event)
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const { title, description } = await readValidatedBody(event, Body.parse)
  if (!useSavedStarters().rename(id, title, description)) {
    throw createError({ statusCode: 404, statusMessage: 'No such starter.' })
  }
  audit(user.id, 'starter.rename', id, { title })
  return { ok: true }
})
