import { modrinthPack } from '@flytower/providers'
import { z } from 'zod'

const Query = z.object({ q: z.string().max(100).default('') })

/** Modrinth modpacks a server here can run. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'servers.create')
  const { q } = await getValidatedQuery(event, Query.parse)
  return providerCall(() =>
    modrinthPack(fetch, useRuntimeConfig().modrinthApi).searchModpacks(q, { limit: 20 }),
  )
})
