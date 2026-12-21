/**
 * Purpur (https://purpurmc.org), a fork of Paper with more settings, through its download API
 * v2. Purpur publishes only an MD5 for each build: it catches a broken download, and the
 * download itself comes over HTTPS from Purpur's own site, one of the trusted sources.
 */
import { cached, getJson } from './http.ts'
import type { Mojang } from './mojang.ts'
import { compareMc } from './paper.ts'
import {
  ProviderError,
  type Fetch,
  type LoaderProvider,
  type ResolvedServer,
  type VersionEntry,
} from './types.ts'

const API = 'https://api.purpurmc.org/v2/purpur'

interface Project {
  versions?: string[]
}
interface Version {
  builds?: { latest?: string; all?: string[] }
}
interface Build {
  build?: string
  result?: string
  md5?: string
}

const isBuild = (b: string) => /^\d{1,9}$/.test(b)

export function purpurProvider(fetchImpl: Fetch, mojang: Mojang, base = API): LoaderProvider {
  const cache = cached<unknown>(10 * 60_000)
  const get = <T>(path: string) =>
    cache(path, () => getJson<T>(fetchImpl, `${base}${path}`, 'Purpur')) as Promise<T>

  async function builds(mc: string): Promise<{ latest: string | null; all: string[] }> {
    let v: Version
    try {
      v = await get<Version>(`/${encodeURIComponent(mc)}`)
    } catch (err) {
      if (err instanceof ProviderError && /doesn't know/.test(err.message)) {
        return { latest: null, all: [] }
      }
      throw err
    }
    const all = (v.builds?.all ?? []).filter(isBuild).sort((a, b) => Number(b) - Number(a))
    const latest = v.builds?.latest
    return { latest: latest && isBuild(latest) ? latest : (all[0] ?? null), all }
  }

  return {
    id: 'purpur',
    name: 'Purpur',
    async minecraftVersions() {
      // Purpur builds only releases.
      const project = await get<Project>('')
      return [...new Set(project.versions ?? [])]
        .sort((a, b) => compareMc(b, a))
        .map((id): VersionEntry => ({ id, stable: true }))
    },
    async loaderVersions(mc) {
      return (await builds(mc)).all.map((id) => ({ id, stable: true }))
    },
    async resolve(mc, build = 'latest-stable'): Promise<ResolvedServer> {
      const list = await builds(mc)
      if (list.all.length === 0)
        throw new ProviderError(`Purpur doesn't support Minecraft ${mc} yet.`)
      const chosen = build === 'latest-stable' ? list.latest : list.all.find((b) => b === build)
      if (!chosen) throw new ProviderError(`Purpur has no build ${build} for Minecraft ${mc}.`)
      const path = `/${encodeURIComponent(mc)}/${chosen}`
      const info = await get<Build>(path)
      if (info.result !== 'SUCCESS') {
        throw new ProviderError(`Purpur build ${chosen} for Minecraft ${mc} failed to build.`)
      }
      const md5 = info.md5 ?? ''
      if (!/^[0-9a-f]{32}$/i.test(md5)) {
        throw new ProviderError(`Purpur lists no checksum for build ${chosen}.`)
      }
      return {
        url: `${base}${path}/download`,
        hash: { algorithm: 'md5', value: md5.toLowerCase() },
        javaMajor: await mojang.javaMajor(mc),
        loaderVersion: chosen,
      }
    },
  }
}
