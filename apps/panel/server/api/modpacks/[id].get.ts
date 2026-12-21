import { z } from 'zod'
import { PACK_ID } from '../../modpacks/service'

const Params = z.object({ id: z.string().regex(PACK_ID) })

/** A staged modpack: what it becomes, what it leaves out and what it copies in. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'servers.create')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  return packCall(() => useModpacks().get(id))
})
