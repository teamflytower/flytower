/** Modrinth (https://docs.modrinth.com/api/), API v2. No key is needed for reading. */
import { cached, USER_AGENT } from './http.ts'
import type {
  ContentHit,
  ContentKind,
  ContentProvider,
  ContentRef,
  ContentTarget,
  ContentVersion,
  LatestVersion,
  ResolvedContent,
} from './content.ts'
import { ACCEPTS } from './content.ts'
import { LOADERS, PLUGIN_LOADERS } from './loaders.ts'
import { ProviderError, SourceDown, type Fetch } from './types.ts'

const API = 'https://api.modrinth.com/v2'

interface SearchResponse {
  hits: {
    project_id: string
    slug: string
    title: string
    description: string
    author: string
    icon_url: string | null
    downloads: number
    project_type: string
    server_side: string
    /** Its loaders among its categories. */
    categories?: string[]
  }[]
  total_hits: number
}

interface Project {
  id: string
  slug: string
  title: string
  project_type: string
  server_side: string
  loaders: string[]
}

interface Version {
  id: string
  project_id: string
  version_number: string
  version_type: 'release' | 'beta' | 'alpha'
  loaders: string[]
  game_versions: string[]
  date_published: string
  files: {
    url: string
    filename: string
    primary: boolean
    size: number
    hashes: { sha512?: string; sha1?: string }
  }[]
  dependencies: {
    version_id: string | null
    project_id: string | null
    dependency_type: 'required' | 'optional' | 'incompatible' | 'embedded'
  }[]
}

const CHANNEL_RANK = { release: 0, beta: 1, alpha: 2 } as const

/** Loaders to ask Modrinth for. Datapacks are their own "loader" there. */
export const loadersFor = (kind: ContentKind, target: Pick<ContentTarget, 'loader'>): string[] =>
  kind === 'datapack'
    ? ['datapack']
    : kind === 'plugin'
      ? [...PLUGIN_LOADERS]
      : [...LOADERS[target.loader].modrinth]

/** Most hashes sent in one bulk update request. */
const HASHES_PER_REQUEST = 500
/** Most ids asked for in one bulk project or version request, to keep URLs short. */
const IDS_PER_REQUEST = 100

const chunks = <T>(list: T[], size: number) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) =>
    list.slice(i * size, (i + 1) * size),
  )

/** Newest release first, then betas, then alphas. */
export function rankVersions<T extends { version_type: string; date_published: string }>(
  list: T[],
): T[] {
  return [...list].sort(
    (a, b) =>
      CHANNEL_RANK[a.version_type as keyof typeof CHANNEL_RANK] -
        CHANNEL_RANK[b.version_type as keyof typeof CHANNEL_RANK] ||
      b.date_published.localeCompare(a.date_published),
  )
}

/**
 * Where one release has a file for each of several loaders the server runs (Quilt and Fabric,
 * on Quilt), puts the file for the loader it prefers first, keeping the releases in order.
 */
export function preferLoaders<T extends { version_number: string; loaders: string[] }>(
  ranked: T[],
  prefs: string[],
): T[] {
  if (prefs.length < 2) return ranked
  const pref = (v: T) => Math.min(...v.loaders.map((l) => prefs.indexOf(l)).filter((i) => i >= 0))
  const release = new Map<string, number>()
  ranked.forEach((v, i) => release.has(v.version_number) || release.set(v.version_number, i))
  return ranked
    .map((v, i) => ({ v, i }))
    .sort(
      (a, b) =>
        release.get(a.v.version_number)! - release.get(b.v.version_number)! ||
        pref(a.v) - pref(b.v) ||
        a.i - b.i,
    )
    .map(({ v }) => v)
}

export function modrinthProvider(
  fetchImpl: Fetch = globalThis.fetch,
  api: string = API,
): ContentProvider {
  const cache = cached<unknown>(10 * 60_000)

  async function request<T>(path: string, body?: unknown): Promise<T | null> {
    let res: Response
    try {
      res = await fetchImpl(`${api}${path}`, {
        headers: {
          'user-agent': USER_AGENT,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(20_000),
      })
    } catch {
      throw new SourceDown("Couldn't reach Modrinth. Check the server's internet connection.")
    }
    if (res.status === 404) return null
    if (res.status === 429) throw new SourceDown('Modrinth is busy. Try again in a minute.')
    if (!res.ok) throw new SourceDown(`Modrinth answered ${res.status}. Try again in a minute.`)
    return res.json() as Promise<T>
  }

  function get<T>(path: string): Promise<T | null> {
    return cache(path, () => request<T>(path)) as Promise<T | null>
  }

  /** Puts an answer in the cache, as if `path` had just been fetched. */
  const seed = (path: string, value: unknown) => void cache(path, () => Promise.resolve(value))

  async function project(idOrSlug: string): Promise<Project> {
    if (!/^[\w.-]{1,64}$/.test(idOrSlug))
      throw new ProviderError(`"${idOrSlug}" isn't a Modrinth project.`)
    const p = await get<Project>(`/project/${encodeURIComponent(idOrSlug)}`)
    if (!p) throw new ProviderError(`Modrinth has no project called "${idOrSlug}".`)
    return p
  }

  /** What this project can be installed as, preferring what the target server runs. */
  function kindOf(p: Project, wanted?: ContentKind, target?: ContentTarget): ContentKind {
    const can: ContentKind[] = []
    const modish = p.project_type === 'mod' || p.project_type === 'plugin'
    if (
      p.project_type === 'mod' &&
      p.loaders.some((l) => l !== 'datapack' && !(PLUGIN_LOADERS as readonly string[]).includes(l))
    )
      can.push('mod')
    if (modish && p.loaders.some((l) => (PLUGIN_LOADERS as readonly string[]).includes(l)))
      can.push('plugin')
    if (p.project_type === 'datapack' || p.loaders.includes('datapack')) can.push('datapack')
    if (wanted) {
      if (!can.includes(wanted)) {
        throw new ProviderError(`${p.title} isn't available as a ${wanted} on Modrinth.`)
      }
      return wanted
    }
    if (!can.length) {
      throw new ProviderError(
        `${p.title} is a ${p.project_type}, which Flytower can't install yet.`,
      )
    }
    const fits = target ? can.find((k) => ACCEPTS[target.loader].includes(k)) : undefined
    return fits ?? can[0]!
  }

  async function compatible(p: Project, kind: ContentKind, target: ContentTarget) {
    const q = new URLSearchParams({
      loaders: JSON.stringify(loadersFor(kind, target)),
      game_versions: JSON.stringify([target.minecraft]),
    })
    return preferLoaders(
      rankVersions((await get<Version[]>(`/project/${p.id}/version?${q}`)) ?? []),
      loadersFor(kind, target),
    )
  }

  function toResolved(p: Project, v: Version, kind: ContentKind): ResolvedContent {
    const clientOnly = kind !== 'datapack' && p.server_side === 'unsupported'
    const file = v.files.find((f) => f.primary) ?? v.files[0]
    if (!file) throw new ProviderError(`${p.title} ${v.version_number} has no file to download.`)
    if (!file.hashes.sha512) {
      throw new ProviderError(`Modrinth publishes no checksum for ${p.title} ${v.version_number}.`)
    }
    if (!/^[\w.+-]{1,160}$/.test(file.filename)) {
      throw new ProviderError(`${p.title} has an unusual file name, so it was not installed.`)
    }
    return {
      source: 'modrinth',
      projectId: p.id,
      slug: p.slug,
      title: p.title,
      versionId: v.id,
      versionNumber: v.version_number,
      kind,
      filename: file.filename,
      url: file.url,
      hash: { algorithm: 'sha512', value: file.hashes.sha512 },
      size: file.size,
      dependencies: v.dependencies
        .filter((d) => d.dependency_type === 'required' && d.project_id)
        .map((d) => ({ projectId: d.project_id!, versionId: d.version_id })),
      incompatible: v.dependencies
        .filter((d) => d.dependency_type === 'incompatible' && d.project_id)
        .map((d) => d.project_id!),
      ...(clientOnly ? { clientOnly } : {}),
    }
  }

  return {
    id: 'modrinth',
    name: 'Modrinth',

    async search(query, { kind, target, limit = 20, offset = 0, clientOnly = false }) {
      const sided = kind !== 'datapack' && !clientOnly
      const facets: string[][] = [
        // Modrinth files most plugins as mods that run on plugin platforms.
        kind === 'plugin' ? ['project_type:plugin', 'project_type:mod'] : [`project_type:${kind}`],
        [`versions:${target.minecraft}`],
        // Quilt runs Fabric mods too.
        ...(kind === 'mod' ? [LOADERS[target.loader].modrinth.map((l) => `categories:${l}`)] : []),
        ...(kind === 'plugin' ? [PLUGIN_LOADERS.map((l) => `categories:${l}`)] : []),
        // Client-only mods usually do nothing on a server, so they're left out unless asked for.
        ...(sided ? [['server_side:required', 'server_side:optional']] : []),
      ]
      const q = new URLSearchParams({
        query: query.slice(0, 100),
        facets: JSON.stringify(facets),
        limit: String(Math.min(Math.max(limit, 1), 50)),
        offset: String(Math.max(offset, 0)),
        index: query ? 'relevance' : 'downloads',
      })
      const res = await get<SearchResponse>(`/search?${q}`)
      // A mod listed under another of the loaders this one runs (Fabric, on Quilt) says so.
      const madeFor = (categories: string[] = []) => {
        if (kind !== 'mod' || categories.includes(target.loader)) return {}
        const other = categories.find((c) => LOADERS[target.loader].modrinth.includes(c))
        return other ? { madeFor: other } : {}
      }
      const hits = (res?.hits ?? [])
        .filter((h) => !sided || h.server_side !== 'unsupported')
        .map((h): ContentHit => ({
          source: 'modrinth',
          projectId: h.project_id,
          slug: h.slug,
          title: h.title,
          description: h.description,
          author: h.author,
          iconUrl: h.icon_url || null,
          downloads: h.downloads,
          kind,
          ...madeFor(h.categories),
          serverSide:
            h.server_side === 'required' ||
            h.server_side === 'optional' ||
            (h.server_side === 'unsupported' && kind !== 'datapack')
              ? h.server_side
              : 'unknown',
        }))
      return { hits, total: res?.total_hits ?? 0 }
    },

    async versions(idOrSlug, { kind, target }): Promise<ContentVersion[]> {
      const p = await project(idOrSlug)
      return (await compatible(p, kindOf(p, kind, target), target)).map((v) => ({
        versionId: v.id,
        versionNumber: v.version_number,
        channel: v.version_type,
        published: v.date_published,
        minecraft: v.game_versions,
      }))
    },

    async latestByHashes(hashes, { loaders, minecraft, channels }) {
      const out = new Map<string, LatestVersion>()
      const unique = [...new Set(hashes)].filter((h) => /^[0-9a-f]{128}$/.test(h))
      for (const batch of chunks(unique, HASHES_PER_REQUEST)) {
        const res = await request<Record<string, Version>>('/version_files/update', {
          hashes: batch,
          algorithm: 'sha512',
          loaders,
          game_versions: [minecraft],
          ...(channels ? { version_types: channels } : {}),
        })
        for (const hash of batch) {
          const v = res?.[hash]
          if (!v) continue
          // Keep the version too, so a plan that picks it fetches nothing more.
          seed(`/version/${v.id}`, v)
          out.set(hash, {
            projectId: v.project_id,
            versionId: v.id,
            versionNumber: v.version_number,
            channel: v.version_type,
          })
        }
      }
      return out
    },

    async prime({ projects, versions }) {
      const ok = (id: string) => /^[\w.-]{1,64}$/.test(id)
      try {
        for (const batch of chunks([...new Set(projects)].filter(ok), IDS_PER_REQUEST)) {
          const q = new URLSearchParams({ ids: JSON.stringify(batch) })
          for (const p of (await request<Project[]>(`/projects?${q}`)) ?? []) {
            seed(`/project/${p.id}`, p)
            seed(`/project/${p.slug}`, p)
          }
        }
        for (const batch of chunks([...new Set(versions)].filter(ok), IDS_PER_REQUEST)) {
          const q = new URLSearchParams({ ids: JSON.stringify(batch) })
          for (const v of (await request<Version[]>(`/versions?${q}`)) ?? []) {
            seed(`/version/${v.id}`, v)
          }
        }
      } catch (err) {
        // Only an optimisation: the plan fetches what's missing one by one.
        if (!(err instanceof ProviderError)) throw err
      }
    },

    async resolve(ref: ContentRef, target: ContentTarget): Promise<ResolvedContent> {
      const p = await project(ref.project)
      const kind = kindOf(p, ref.kind, target)
      if (ref.version) {
        // An exact version: by id, or by version number among this project's versions.
        const byId = /^[A-Za-z0-9]{8}$/.test(ref.version)
          ? await get<Version>(`/version/${ref.version}`)
          : null
        const v =
          byId && byId.project_id === p.id
            ? byId
            : ((await get<Version[]>(`/project/${p.id}/version`)) ?? []).find(
                (x) => x.version_number === ref.version,
              )
        if (!v) throw new ProviderError(`${p.title} has no version "${ref.version}".`)
        const loaders = loadersFor(kind, target)
        if (!v.loaders.some((l) => loaders.includes(l))) {
          throw new ProviderError(
            `${p.title} ${v.version_number} isn't made for ${loaders.join(' or ')}.`,
          )
        }
        if (!v.game_versions.includes(target.minecraft)) {
          // Minecraft still loads a datapack made for another version, and packs often
          // pin ones whose tags lag behind, so that's only a warning. A mod would crash.
          if (kind === 'datapack') return { ...toResolved(p, v, kind), otherMinecraft: true }
          throw new ProviderError(
            `${p.title} ${v.version_number} isn't made for Minecraft ${target.minecraft}.`,
          )
        }
        return toResolved(p, v, kind)
      }
      const [v] = await compatible(p, kind, target)
      if (!v) {
        throw new ProviderError(
          `${p.title} has no version for ${kind === 'mod' ? `${target.loader} on ` : kind === 'plugin' ? 'Paper on ' : ''}Minecraft ${target.minecraft}.`,
        )
      }
      return toResolved(p, v, kind)
    },
  }
}
