/**
 * Reading starter YAML and choosing a Minecraft version for one. Kept apart from the files
 * themselves (files.ts) so tests can read them straight from disk.
 */
import {
  resolveAll,
  SourceDown,
  type ContentProvider,
  type LoaderProvider,
  type VanillaTweaksProvider,
} from '@flytower/providers'
import { issuePath, type SpecIssue } from '../../shared/spec'
import { Starter, STARTER_ID, summarise, type StarterSummary } from '../../shared/starters'
import { toWanted } from '../spec/plan'

export type ParsedStarter = { ok: true; starter: Starter } | { ok: false; issues: SpecIssue[] }

export function parseStarter(text: string): ParsedStarter {
  let raw: unknown
  try {
    raw = Bun.YAML.parse(text)
  } catch (err) {
    return { ok: false, issues: [{ path: '', message: (err as Error).message }] }
  }
  const r = Starter.safeParse(raw)
  if (r.success) return { ok: true, starter: r.data }
  return {
    ok: false,
    issues: r.error.issues.map((i) => ({ path: issuePath(i.path), message: i.message })),
  }
}

export class Starters {
  private readonly byId = new Map<string, Starter>()

  /** `files` maps a file name such as survival.yaml to its text. A bad file is a bug: it throws. */
  constructor(files: Record<string, string>) {
    for (const [file, text] of Object.entries(files)) {
      const id = file.replace(/\.ya?ml$/, '')
      if (!STARTER_ID.test(id)) throw new Error(`Starter ${file} has a bad file name.`)
      const parsed = parseStarter(text)
      if (!parsed.ok) {
        throw new Error(
          `Starter ${file}: ${parsed.issues.map((i) => `${i.path} ${i.message}`).join('; ')}`,
        )
      }
      this.byId.set(id, parsed.starter)
    }
  }

  get(id: string): Starter | undefined {
    return this.byId.get(id)
  }

  /** In the order they're shown: vanilla first, then by how much they bring. */
  list(): StarterSummary[] {
    return [...this.byId]
      .map(([id, s]) => summarise(id, s))
      .sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id) || a.title.localeCompare(b.title))
  }
}

/** The built-ins' order on the Start page. Anything not listed comes after, by title. */
const ORDER = ['survival', 'fast-survival', 'creative-flat', 'community', 'small-machine']

export interface VersionDeps {
  loader: LoaderProvider
  modrinth: ContentProvider
  hangar?: ContentProvider
  vanillatweaks?: VanillaTweaksProvider
}

export interface StarterVersion {
  /** The newest release everything in the starter supports, or null when none was found. */
  minecraft: string | null
  /** The newest release of all, to say why an older one was picked. */
  newest: string | null
  /** The starter names its own version (a saved one does), so that one was kept. */
  kept?: boolean
}

/**
 * The newest Minecraft release everything in a starter has a version for, or the one it names
 * itself. Walks the
 * releases newest first, up to `tries` of them; the sources cache what they fetch, so
 * the usual answer (the newest) costs one pass.
 */
export async function starterVersion(
  starter: Starter,
  deps: VersionDeps,
  tries = 12,
): Promise<StarterVersion> {
  const releases = (await deps.loader.minecraftVersions({ includeSnapshots: false }))
    .filter((v) => v.stable)
    .map((v) => v.id)
  const newest = releases[0] ?? null
  const own = starter.spec.loader.minecraft
  if (own) return { minecraft: own, newest, kept: true }
  const content = starter.spec.content
  if (!content.length) return { minecraft: newest, newest }
  const loader = starter.spec.loader.type
  for (const minecraft of releases.slice(0, tries)) {
    const set = await resolveAll(content.map(toWanted), { loader, minecraft }, deps.modrinth, {
      hangar: deps.hangar,
      vanillatweaks: deps.vanillatweaks,
    })
    // An outage isn't a missing version: say so rather than walking on to older releases.
    if (set.unavailable) throw new SourceDown(set.unavailable)
    if (!set.problems.length) return { minecraft, newest }
  }
  return { minecraft: null, newest }
}
