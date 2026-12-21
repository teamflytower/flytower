/** Turns a list of wanted content into exact files, pulling in required dependencies. */
import type { ContentProvider, ContentRef, ContentTarget, ResolvedContent } from './content.ts'
import { ProviderError, SourceDown } from './types.ts'
import { resolveUrl, type UrlRef } from './url.ts'
import type { TweakType, VanillaTweaksProvider } from './vanillatweaks.ts'

export type WantedContent = (
  | { modrinth: string; version?: string }
  | { hangar: string; version?: string }
  | UrlRef
  | { vanillatweaks: string; tweak?: TweakType }
) & {
  kind?: ContentRef['kind']
  /**
   * Switched off: still resolved so it's ready to switch on, but a failure is only a
   * warning, since nothing runs it.
   */
  optional?: boolean
}

export type ResolvedItem = ResolvedContent & {
  requiredBy: string[]
  /** Whether it runs: asked for and switched on, or needed by something that runs. */
  enabled: boolean
  /** Asked for in the list, rather than pulled in as a dependency. */
  asked: boolean
}

export interface ResolvedSet {
  /** Everything to install, in a stable order: what was asked for, then dependencies. */
  items: ResolvedItem[]
  /** Problems that should stop an apply. */
  problems: string[]
  /** Things to know that don't stop an apply, like client-only items. */
  warnings: string[]
  /** Set when a source couldn't be reached or answered with an error, so a retry may help. */
  unavailable?: string
}

const MAX_ITEMS = 500

export interface ResolveOptions {
  /**
   * The version to keep for a project (by id or slug) when nothing pins one, usually from
   * the lockfile, so an apply doesn't quietly upgrade things.
   */
  pinned?: (project: string) => string | undefined
  vanillatweaks?: VanillaTweaksProvider
  hangar?: ContentProvider
}

export async function resolveAll(
  wanted: WantedContent[],
  target: ContentTarget,
  modrinth: ContentProvider,
  opts: ResolveOptions = {},
): Promise<ResolvedSet> {
  const pin = (project: string, version?: string | null) =>
    version ?? opts.pinned?.(project) ?? undefined
  const byProject = new Map<string, ResolvedContent & { requiredBy: string[] }>()
  const problems: string[] = []
  const warnings: string[] = []
  let unavailable: string | undefined
  /** Asked-for projects, and whether each is switched on. */
  const askedOn = new Map<string, boolean>()
  // A switched-off item's failures, and its dependencies', don't stop anything.
  const fail = (optional: boolean | undefined, message: string) =>
    (optional ? warnings : problems).push(
      optional
        ? `${message.replace(/\.$/, '')} (it's switched off, so it's kept as it is).`
        : message,
    )
  const queue: {
    ref: ContentRef
    by: string | null
    from: ContentProvider
    optional: boolean
  }[] = []

  for (const w of wanted) {
    const optional = w.optional === true
    if ('vanillatweaks' in w) {
      if (!opts.vanillatweaks) {
        problems.push('Vanilla Tweaks is turned off.')
        continue
      }
      try {
        const r = await opts.vanillatweaks.resolve(
          { pack: w.vanillatweaks, tweak: w.tweak },
          target.minecraft,
        )
        const kept = opts.pinned?.(r.projectId)
        const item = kept ? { ...r, versionId: kept, versionNumber: kept } : r
        if (byProject.has(r.projectId)) problems.push(`${r.title} is listed twice.`)
        byProject.set(r.projectId, { ...item, requiredBy: [] })
        askedOn.set(r.projectId, !optional)
      } catch (err) {
        if (!(err instanceof ProviderError)) throw err
        if (err instanceof SourceDown) unavailable ??= err.message
        fail(optional, err.message)
      }
      continue
    }
    if ('url' in w) {
      const r = resolveUrl(w)
      if (byProject.has(r.projectId)) problems.push(`${r.filename} is listed twice.`)
      byProject.set(r.projectId, { ...r, requiredBy: [] })
      askedOn.set(r.projectId, !optional)
      continue
    }
    if ('hangar' in w) {
      if (!opts.hangar) {
        problems.push('Hangar is turned off.')
        continue
      }
      queue.push({
        ref: { project: w.hangar, version: pin(w.hangar, w.version), kind: w.kind },
        by: null,
        from: opts.hangar,
        optional,
      })
      continue
    }
    queue.push({
      ref: { project: w.modrinth, version: pin(w.modrinth, w.version), kind: w.kind },
      by: null,
      from: modrinth,
      optional,
    })
  }

  // Asked-for items first, so their pinned versions win over what a dependency would pick.
  const asked = new Set<string>()
  while (queue.length) {
    const { ref, by, from, optional } = queue.shift()!
    let r: ResolvedContent
    try {
      r = await from.resolve(ref, target)
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err
      if (err instanceof SourceDown) unavailable ??= err.message
      fail(optional, by ? `${by} needs ${ref.project}, but: ${err.message}` : err.message)
      continue
    }
    const seen = byProject.get(r.projectId)
    if (seen) {
      if (by && !seen.requiredBy.includes(by)) seen.requiredBy.push(by)
      if (!by && asked.has(r.projectId)) problems.push(`${r.title} is listed twice.`)
      if (!by) {
        asked.add(r.projectId)
        askedOn.set(r.projectId, !optional)
      }
      continue
    }
    if (!by) {
      asked.add(r.projectId)
      askedOn.set(r.projectId, !optional)
    }
    byProject.set(r.projectId, { ...r, requiredBy: by ? [by] : [] })
    if (byProject.size > MAX_ITEMS)
      throw new ProviderError('That is too much content for one server.')
    for (const d of r.dependencies) {
      if (byProject.has(d.projectId)) {
        const s = byProject.get(d.projectId)!
        if (!s.requiredBy.includes(r.title)) s.requiredBy.push(r.title)
        continue
      }
      queue.push({
        ref: { project: d.projectId, version: pin(d.projectId, d.versionId) },
        by: r.title,
        from,
        optional,
      })
    }
  }

  // What runs: everything switched on, and whatever those need, followed until it settles.
  const all = [...byProject.values()]
  const on = new Set<string>()
  for (const [id, enabled] of askedOn) if (enabled) on.add(id)
  const onTitles = () => new Set(all.filter((i) => on.has(i.projectId)).map((i) => i.title))
  for (let grew = true; grew;) {
    grew = false
    const titles = onTitles()
    for (const item of all) {
      if (!on.has(item.projectId) && item.requiredBy.some((t) => titles.has(t))) {
        on.add(item.projectId)
        grew = true
      }
    }
  }
  const items: ResolvedItem[] = all.map((i) => ({
    ...i,
    enabled: on.has(i.projectId),
    asked: askedOn.has(i.projectId),
  }))
  const titles = onTitles()
  for (const item of items) {
    if (askedOn.get(item.projectId) !== false || !item.enabled) continue
    const needs = item.requiredBy.filter((t) => titles.has(t))
    problems.push(
      `${item.title} is switched off, but ${listOf(needs)} ${needs.length === 1 ? 'needs' : 'need'} it. Switch ${listOf(needs)} off too, or keep ${item.title} on.`,
    )
  }
  for (const item of items) {
    if (!item.enabled) continue
    for (const bad of item.incompatible) {
      const other = byProject.get(bad)
      if (other && on.has(other.projectId)) {
        problems.push(`${item.title} can't run alongside ${other.title}.`)
      }
    }
  }
  const names = new Map<string, string>()
  for (const item of items) {
    const key = `${item.kind}/${item.filename}`
    const clash = names.get(key)
    if (clash) problems.push(`${item.title} and ${clash} use the same file name.`)
    names.set(key, item.title)
  }
  for (const item of items) {
    if (!item.clientOnly || !item.enabled) continue
    const source = item.source === 'modrinth' ? 'Modrinth' : 'Its source'
    warnings.push(
      asked.has(item.projectId) || !item.requiredBy.length
        ? `${source} marks ${item.title} as client-only. It's installed because you asked for it; remove it if the server won't start.`
        : `${source} marks ${item.title} as client-only. It's installed because ${listOf(item.requiredBy)} ${item.requiredBy.length === 1 ? 'needs' : 'need'} it; remove ${listOf(item.requiredBy)} if the server won't start.`,
    )
  }
  for (const item of items) {
    if (item.otherMinecraft && item.enabled) {
      warnings.push(
        `${item.title} ${item.versionNumber} isn't made for Minecraft ${target.minecraft}. It's installed because that version is pinned.`,
      )
    }
  }
  return { items, problems, warnings, ...(unavailable ? { unavailable } : {}) }
}

/** "A", "A and B", "A, B and C". */
function listOf(names: string[]) {
  return names.length < 2
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}
