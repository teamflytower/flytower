import { z } from 'zod'

const Params = z.object({ name: z.string().max(40) })

/** The server's profiles: any being recorded, then the saved ones, newest first (#423). */
export default defineEventHandler(async (event) => {
  await requireServerPermission(event, 'server.profile')
  const { name } = await getValidatedRouterParams(event, Params.parse)
  findServer(name)
  return useProfiles().list(name)
})
