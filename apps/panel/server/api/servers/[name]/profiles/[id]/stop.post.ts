import { z } from 'zod'

const Params = z.object({ name: z.string().max(40), id: z.string().max(40) })

/** Ends a recording early. The probe saves what it has. */
export default defineEventHandler(async (event) => {
  await requireServerPermission(event, 'server.profile')
  const { user } = await requireUser(event)
  const { name, id } = await getValidatedRouterParams(event, Params.parse)
  findServer(name)
  await profileAction(event, () => useProfiles().stop(name, id))
  audit(user.id, 'profile.stop', name, { id })
  return { stopping: true }
})
