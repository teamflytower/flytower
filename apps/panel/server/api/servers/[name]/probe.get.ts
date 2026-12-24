import { z } from 'zod'

const Params = z.object({ name: z.string().max(40) })

/** The server's flytower-probe: whether it's on, and what it said lately (see `probeView`). */
export default defineEventHandler(async (event) => {
  await requireServerPermission(event, 'server.view')
  const { name } = await getValidatedRouterParams(event, Params.parse)
  return probeView(findServer(name))
})
