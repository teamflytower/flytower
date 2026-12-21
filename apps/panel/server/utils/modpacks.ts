import { join } from 'node:path'
import { modrinthPack, type ModrinthPack } from '@flytower/providers'
import { PackError, PackStage } from '../modpacks/service'

let stage: PackStage | undefined
let source: ModrinthPack | undefined

/** Modrinth's modpack endpoints, shared so their cache is too. */
export function usePackSource(): ModrinthPack {
  source ??= modrinthPack(fetch, useRuntimeConfig().modrinthApi)
  return source
}

/** Modpacks waiting to become servers. */
export function useModpacks(): PackStage {
  const config = useRuntimeConfig()
  stage ??= new PackStage({
    dir: join(config.importsDir, 'modpacks'),
    modrinth: usePackSource(),
  })
  return stage
}

/** Runs a pack step, turning its failures into readable 4xx/502 errors. */
export async function packCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await providerCall(fn)
  } catch (err) {
    if (err instanceof PackError) throw createError({ statusCode: 400, statusMessage: err.message })
    throw err
  }
}
