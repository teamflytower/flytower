import { z } from 'zod'

const Params = z.object({ name: z.string().max(40), id: z.string().max(40) })

/** Deletes a saved profile, or clears a failed one. */
export default defineEventHandler(async (event) => {
  await requireServerPermission(event, 'server.profile')
  const { user } = await requireUser(event)
  const { name, id } = await getValidatedRouterParams(event, Params.parse)
  findServer(name)
  await profileAction(event, () => useProfiles().remove(name, id))
  audit(user.id, 'profile.delete', name, { id })
  return { deleted: true }
})
