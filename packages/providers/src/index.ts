import { fabricProvider } from './fabric.ts'
import { Mojang, vanillaProvider } from './mojang.ts'
import { neoforgeProvider } from './neoforge.ts'
import { paperProvider } from './paper.ts'
import { purpurProvider } from './purpur.ts'
import { quiltProvider } from './quilt.ts'
import type { Fetch, LoaderId, LoaderProvider } from './types.ts'

export * from './types.ts'
export { downloadVerified } from './download.ts'
export { Mojang } from './mojang.ts'
export { dashed, lookupPlayer, offlineUuid, PLAYER_NAME, type PlayerProfile } from './players.ts'
export {
  DEFAULT_SKINS,
  defaultSkin,
  fetchSkinHash,
  fetchTexture,
  isMojangUuid,
  isPng,
  skinHash,
  uuidHex,
} from './skins.ts'

/** The built-in, trusted loader providers. */
export function createLoaders(
  fetchImpl: Fetch = globalThis.fetch,
): Record<LoaderId, LoaderProvider> {
  const mojang = new Mojang(fetchImpl)
  return {
    vanilla: vanillaProvider(mojang),
    fabric: fabricProvider(fetchImpl, mojang),
    quilt: quiltProvider(fetchImpl, mojang),
    neoforge: neoforgeProvider(fetchImpl, mojang),
    paper: paperProvider(fetchImpl, mojang),
    purpur: purpurProvider(fetchImpl, mojang),
  }
}
export * from './content.ts'
export { contentFamily, LOADERS, PLUGIN_LOADERS, type LoaderInfo } from './loaders.ts'
export { neoforgeLaunch, neoforgeMinecraft, neoforgeProvider } from './neoforge.ts'
export { installedFiles, launchFor } from './launch.ts'
export { paperProvider } from './paper.ts'
export { purpurProvider } from './purpur.ts'
export { quiltProvider } from './quilt.ts'
export { hangarProvider } from './hangar.ts'
export { loadersFor as modrinthLoaders, modrinthProvider, rankVersions } from './modrinth.ts'
export { resolveUrl, type UrlRef } from './url.ts'
export { resolveAll, type ResolvedItem, type ResolvedSet, type WantedContent } from './resolve.ts'
export {
  parseCategories,
  requestDownload,
  vanillaTweaksProvider,
  vtVersions,
  type TweakType,
  type VanillaTweaksProvider,
  type VtCatalogue,
  type VtCategory,
  type VtPack,
} from './vanillatweaks.ts'
export {
  CLIENT_KINDS,
  modrinthPack,
  type ClientKind,
  type HashMatch,
  type ModpackHit,
  type ModpackVersion,
  type ModrinthPack,
  type PackFile,
  type PackProject,
} from './modrinth-pack.ts'
