/**
 * Quilt (https://quiltmc.org), from its meta server. Quilt has no ready-made server jar, so a
 * Quilt server is made by running its installer once: it downloads the loader's libraries, the
 * vanilla server and a small launch jar that starts them. The meta server publishes a SHA-256 for
 * each installer, which the download checks.
 *
 * Quilt's loader runs any Minecraft version its meta lists, and takes most Fabric mods too.
 */
import { cached, getJson } from './http.ts'
import type { Mojang } from './mojang.ts'
import {
  ProviderError,
  type Fetch,
  type LoaderProvider,
  type ResolvedServer,
  type VersionEntry,
} from './types.ts'

const META = 'https://meta.quiltmc.org/v3'
/** Where installers may come from, whatever the meta says. */
const MAVEN = 'https://maven.quiltmc.org/'

interface GameVersion {
  version: string
  stable: boolean
}
interface LoaderVersion {
  version: string
}
interface InstallerVersion {
  version: string
  url: string
  hashes?: { sha256?: string }
}

/** Quilt marks pre-releases in the version (0.31.0-beta.9); everything else is stable. */
const stable = (v: string) => !v.includes('-')

/** How a Quilt server starts: the launch jar its installer makes. */
export const QUILT_LAUNCH = '-jar quilt-server-launch.jar'
/** What a Quilt server needs from its installer's output. */
export const QUILT_KEEP = ['libraries', 'quilt-server-launch.jar', 'server.jar'] as const

export function quiltProvider(fetchImpl: Fetch, mojang: Mojang, base = META): LoaderProvider {
  const cache = cached<unknown>(10 * 60_000)
  const get = <T>(path: string) =>
    cache(path, () => getJson<T>(fetchImpl, `${base}${path}`, 'Quilt')) as Promise<T>

  const games = () => get<GameVersion[]>('/versions/game')
  const supports = async (mc: string) => (await games()).some((g) => g.version === mc)

  async function loaderVersions(mc: string): Promise<VersionEntry[]> {
    if (!(await supports(mc))) return []
    // The meta lists loaders newest first, and every loader runs every listed game version.
    const list = await get<LoaderVersion[]>('/versions/loader')
    return list.map((l) => ({ id: l.version, stable: stable(l.version) }))
  }

  return {
    id: 'quilt',
    name: 'Quilt',
    async minecraftVersions({ includeSnapshots = false } = {}) {
      return (await games())
        .filter((g) => includeSnapshots || g.stable)
        .map((g) => ({ id: g.version, stable: g.stable }))
    },
    loaderVersions,
    async resolve(mc, loader = 'latest-stable'): Promise<ResolvedServer> {
      const loaders = await loaderVersions(mc)
      if (loaders.length === 0)
        throw new ProviderError(`Quilt doesn't support Minecraft ${mc} yet.`)
      const chosen =
        loader === 'latest-stable'
          ? (loaders.find((l) => l.stable) ?? loaders[0])
          : loaders.find((l) => l.id === loader)
      if (!chosen) throw new ProviderError(`Quilt has no loader ${loader}.`)

      const installers = await get<InstallerVersion[]>('/versions/installer')
      const installer = installers.find((i) => stable(i.version)) ?? installers[0]
      const sha256 = installer?.hashes?.sha256
      if (!installer || !sha256 || !/^[0-9a-f]{64}$/i.test(sha256)) {
        throw new ProviderError('Quilt lists no installer with a checksum.')
      }
      if (!installer.url.startsWith(MAVEN)) {
        throw new ProviderError(`Quilt's installer isn't on its Maven: ${installer.url}`)
      }
      return {
        url: installer.url,
        hash: { algorithm: 'sha256', value: sha256.toLowerCase() },
        javaMajor: await mojang.javaMajor(mc),
        loaderVersion: chosen.id,
        install: {
          args: ['install', 'server', mc, chosen.id, '--download-server', '--install-dir=.'],
          keep: [...QUILT_KEEP],
          launch: QUILT_LAUNCH,
        },
      }
    },
  }
}
