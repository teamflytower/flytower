import { z } from 'zod'
import { STARTER_ID } from '../../../shared/starters'
import { starterVersion } from '../../starters/load'

const Params = z.object({ id: z.string().regex(STARTER_ID) })

/** One starter, with the newest Minecraft release everything in it supports. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'servers.create')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const starter = useStarters().get(id)
  if (!starter) throw createError({ statusCode: 404, statusMessage: 'No such starter.' })
  const version = await providerCall(() =>
    starterVersion(starter, {
      loader: useLoaderSources().get(starter.spec.loader.type),
      modrinth: useModrinth(),
      hangar: useHangar(),
      vanillatweaks: useVanillaTweaks(),
    }),
  )
  return { id, ...starter, ...version }
})
