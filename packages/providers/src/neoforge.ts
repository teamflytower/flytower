/**
 * NeoForge (https://neoforged.net), from its Maven. A NeoForge server is made by running its
 * installer once: it downloads the game and libraries from Mojang and NeoForge's Maven, patches
 * the game, and writes an argument file the server starts from. The Maven publishes a SHA-256
 * for every installer, which the download checks.
 *
 * NeoForge numbers its builds after Minecraft. From 26.1 that's the Minecraft version and a
 * build (26.3.0.119 is Minecraft 26.3; 26.4.1.4 is 26.4.1). Before that it dropped the "1."
 * (21.1.77 is Minecraft 1.21.1; 21.0.x is 1.21). A "-beta" suffix marks a beta build.
 */
import { cached, getJson, getText } from './http.ts'
import type { Mojang } from './mojang.ts'
import { compareMc } from './paper.ts'
import {
  ProviderError,
  type Fetch,
  type LoaderProvider,
  type ResolvedServer,
  type VersionEntry,
} from './types.ts'

const MAVEN = 'https://maven.neoforged.net'
const ARTIFACT = 'net/neoforged/neoforge'

interface Versions {
  versions?: string[]
}

interface Build {
  id: string
  mc: string
  stable: boolean
  /** The build's numbers, for sorting. */
  nums: number[]
}

/** A NeoForge version's Minecraft version, or null for anything else (April Fools builds). */
export function neoforgeMinecraft(version: string): string | null {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?(-beta)?$/.exec(version)
  if (!m) return null
  const [, a, b, c, d] = m
  const at = (n: string) => (n === '0' ? '' : `.${n}`)
  if (d !== undefined) return Number(a) >= 26 ? `${a}.${b}${at(c!)}` : null
  if (Number(a) < 20 || Number(a) >= 26) return null
  return `1.${a}${at(b!)}`
}

function parse(version: string): Build | null {
  const mc = neoforgeMinecraft(version)
  if (!mc) return null
  const nums = version
    .replace(/-beta$/, '')
    .split('.')
    .map(Number)
  return { id: version, mc, stable: !version.endsWith('-beta'), nums }
}

const newestFirst = (a: Build, b: Build) => {
  for (let i = 0; i < Math.max(a.nums.length, b.nums.length); i++) {
    const d = (b.nums[i] ?? 0) - (a.nums[i] ?? 0)
    if (d) return d
  }
  return 0
}

/** Where a build's argument file lands, relative to the server folder. */
export const neoforgeLaunch = (version: string) => `@libraries/${ARTIFACT}/${version}/unix_args.txt`

export function neoforgeProvider(fetchImpl: Fetch, mojang: Mojang, base = MAVEN): LoaderProvider {
  const cache = cached<unknown>(10 * 60_000)

  async function builds(): Promise<Build[]> {
    const list = (await cache('versions', () =>
      getJson<Versions>(fetchImpl, `${base}/api/maven/versions/releases/${ARTIFACT}`, 'NeoForge'),
    )) as Versions
    return (list.versions ?? [])
      .map(parse)
      .filter((b): b is Build => b !== null)
      .sort(newestFirst)
  }

  const forMc = async (mc: string) => (await builds()).filter((b) => b.mc === mc)

  return {
    id: 'neoforge',
    name: 'NeoForge',
    async minecraftVersions() {
      // NeoForge builds only releases of Minecraft.
      const mcs = [...new Set((await builds()).map((b) => b.mc))]
      return mcs.sort((a, b) => compareMc(b, a)).map((id): VersionEntry => ({ id, stable: true }))
    },
    async loaderVersions(mc) {
      return (await forMc(mc)).map((b) => ({ id: b.id, stable: b.stable }))
    },
    async resolve(mc, loader = 'latest-stable'): Promise<ResolvedServer> {
      const list = await forMc(mc)
      if (list.length === 0)
        throw new ProviderError(`NeoForge doesn't support Minecraft ${mc} yet.`)
      const chosen =
        loader === 'latest-stable'
          ? (list.find((b) => b.stable) ?? list[0])
          : list.find((b) => b.id === loader)
      if (!chosen) throw new ProviderError(`NeoForge has no build ${loader} for Minecraft ${mc}.`)
      const v = chosen.id
      const url = `${base}/releases/${ARTIFACT}/${v}/neoforge-${v}-installer.jar`
      const sha256 = (await getText(fetchImpl, `${url}.sha256`, 'NeoForge')).trim().slice(0, 64)
      if (!/^[0-9a-f]{64}$/i.test(sha256)) {
        throw new ProviderError(`NeoForge lists no checksum for ${v}.`)
      }
      return {
        url,
        hash: { algorithm: 'sha256', value: sha256.toLowerCase() },
        javaMajor: await mojang.javaMajor(mc),
        loaderVersion: v,
        install: {
          args: ['--install-server', '.'],
          keep: ['libraries'],
          launch: neoforgeLaunch(v),
        },
      }
    },
  }
}
