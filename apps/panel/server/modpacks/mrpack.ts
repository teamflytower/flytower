/**
 * Turning a Modrinth modpack (`.mrpack`) into a server: its index becomes spec content, each
 * file pinned to the Modrinth version its hash belongs to. Files Modrinth doesn't know are
 * left out, because nothing vouches for them, and so are client-only ones.
 *
 * See https://support.modrinth.com/en/articles/8802351-modrinth-modpack-format-mrpack.
 */
import type { HashMatch, LoaderId, PackProject } from '@flytower/providers'
import { z } from 'zod'
import type { ContentItem } from '../../shared/spec'

const Env = z.enum(['required', 'optional', 'unsupported'])

export const PackIndex = z.object({
  formatVersion: z.literal(1, { error: 'This pack uses a format Flytower doesn’t read yet.' }),
  game: z.literal('minecraft', { error: 'This pack is not for Minecraft.' }),
  versionId: z.string().max(200),
  name: z.string().max(200),
  summary: z.string().max(2000).optional(),
  files: z
    .array(
      z.object({
        path: z.string().max(500),
        hashes: z.object({ sha1: z.string().optional(), sha512: z.string().optional() }),
        env: z.object({ client: Env, server: Env }).partial().optional(),
        downloads: z.array(z.string()).max(10).optional(),
        fileSize: z.number().optional(),
      }),
    )
    .max(2000),
  dependencies: z.record(z.string(), z.string()),
})
export type PackIndex = z.output<typeof PackIndex>

export interface PackItem {
  title: string
  versionNumber: string
  item: ContentItem
}

export interface PackPlan {
  name: string
  version: string
  summary: string | null
  loader: LoaderId
  minecraft: string
  loaderVersion: string | null
  /** Always installed. */
  required: PackItem[]
  /** The pack lets players choose; on unless switched off. */
  optional: PackItem[]
  /** What was left out, and why. */
  skipped: { path: string; reason: string }[]
  /** Why this pack can't become a server here, if it can't. */
  problems: string[]
}

/** The mod loaders a pack can ask for, by the name `.mrpack` files use. */
const MOD_LOADERS: Record<string, LoaderId> = {
  'fabric-loader': 'fabric',
  'quilt-loader': 'quilt',
  neoforge: 'neoforge',
}

/** Loaders packs ask for that Flytower doesn't run. */
const NOT_YET: Record<string, string> = { forge: 'Forge' }

export interface PlanDeps {
  byHashes(sha512s: string[]): Promise<Map<string, HashMatch>>
  projects(ids: string[]): Promise<PackProject[]>
}

export async function planPack(index: PackIndex, deps: PlanDeps): Promise<PackPlan> {
  const problems: string[] = []
  const skipped: PackPlan['skipped'] = []
  const minecraft = index.dependencies.minecraft ?? ''
  if (!minecraft) problems.push("This pack doesn't say which Minecraft version it needs.")
  let loader: LoaderId = 'vanilla'
  let loaderVersion: string | null = null
  for (const [dep, version] of Object.entries(index.dependencies)) {
    if (MOD_LOADERS[dep]) {
      loader = MOD_LOADERS[dep]
      loaderVersion = version
    } else if (NOT_YET[dep]) {
      problems.push(`This is a ${NOT_YET[dep]} pack, which Flytower can't run.`)
    }
  }

  const CLIENT_ONLY = "Only for players' games, not servers."
  // Only what runs on a server: mods for a mod loader, and datapacks for any loader.
  const kindOf = (path: string): 'mod' | 'datapack' | null => {
    if (path.includes('..')) return null
    if (loader !== 'vanilla' && /^mods\/[^/]+\.jar$/.test(path)) return 'mod'
    if (/^datapacks\/[^/]+\.zip$/.test(path)) return 'datapack'
    return null
  }
  const wanted = index.files.filter((f) => {
    if (f.env?.server === 'unsupported') {
      skipped.push({ path: f.path, reason: CLIENT_ONLY })
      return false
    }
    if (!kindOf(f.path)) {
      skipped.push({ path: f.path, reason: 'Not something a server runs.' })
      return false
    }
    if (!f.hashes.sha512) {
      skipped.push({ path: f.path, reason: 'The pack gives no SHA-512 for it.' })
      return false
    }
    return true
  })
  const found = await deps.byHashes(wanted.map((f) => f.hashes.sha512!))
  const titles = new Map(
    (await deps.projects([...found.values()].map((m) => m.projectId))).map((p) => [p.id, p]),
  )

  const required: PackItem[] = []
  const optional: PackItem[] = []
  const seen = new Set<string>()
  for (const f of wanted) {
    const match = found.get(f.hashes.sha512!)
    if (!match) {
      skipped.push({ path: f.path, reason: "Not on Modrinth, so it can't be checked." })
      continue
    }
    if (seen.has(match.projectId)) continue
    seen.add(match.projectId)
    const project = titles.get(match.projectId)
    if (project?.serverSide === 'unsupported' && kindOf(f.path) === 'mod') {
      skipped.push({ path: f.path, reason: CLIENT_ONLY })
      continue
    }
    const entry: PackItem = {
      title: project?.title ?? f.path.slice(f.path.indexOf('/') + 1),
      versionNumber: match.versionNumber,
      item: {
        modrinth: project?.slug ?? match.projectId,
        version: match.versionId,
        kind: kindOf(f.path)!,
      },
    }
    ;(f.env?.server === 'optional' ? optional : required).push(entry)
  }
  const byTitle = (a: PackItem, b: PackItem) => a.title.localeCompare(b.title)
  return {
    name: index.name,
    version: index.versionId,
    summary: index.summary ?? null,
    loader,
    minecraft,
    loaderVersion,
    required: required.sort(byTitle),
    optional: optional.sort(byTitle),
    skipped,
    problems,
  }
}

/** Files a pack may not put in a server folder: code nothing has checked, and what Flytower writes itself. */
export function refusedOverride(rel: string): string | null {
  const lower = rel.toLowerCase()
  if (/\.(jar|class|so|dll|dylib|exe|sh|bat|cmd)$/.test(lower)) {
    return 'Code in pack files is never copied, only mods from Modrinth.'
  }
  if (['server.properties', 'eula.txt', 'server.jar'].includes(lower)) {
    return 'Flytower writes this itself.'
  }
  if (['ops.json', 'whitelist.json', 'banned-players.json', 'banned-ips.json'].includes(lower)) {
    return 'Who can join and manage the server is up to you, not the pack.'
  }
  if (lower.startsWith('libraries/') || lower.startsWith('versions/')) {
    return 'Flytower downloads these itself.'
  }
  return null
}
