import { z } from 'zod'

const Params = z.object({ name: z.string().max(40), id: z.string().max(40) })

/** A saved profile's summary, for the flame graph and the other views. */
export default defineEventHandler(async (event) => {
  await requireServerPermission(event, 'server.profile')
  const { name, id } = await getValidatedRouterParams(event, Params.parse)
  findServer(name)
  return profileAction(event, () => useProfiles().report(name, id))
})
