/**
 * The cheap first pass of the background update check (#104). Modrinth answers "what's the
 * newest build of each of these files?" for a whole server in one request, by the SHA-512s
 * the lockfile keeps. When that proves nothing changed, no plan is needed. Anything it can't
 * prove goes to the full plan, so the badge and the Content tab never disagree.
 */
import {
  modrinthLoaders,
  type ContentProvider,
  type ContentVersion,
  type LoaderId,
} from '@flytower/providers'
import type { ServerSpec } from '../../shared/spec'
import type { Lock, LockedItem } from './lock'

/** The plan's order of preference: releases, then betas, then alphas. */
const CHANNELS: ContentVersion['channel'][] = ['release', 'beta', 'alpha']

/** Locked Modrinth items grouped by the loaders the plan would ask Modrinth for. */
function byLoaders(items: LockedItem[], loader: LoaderId) {
  const groups = new Map<string, { loaders: string[]; items: LockedItem[] }>()
  for (const item of items) {
    const loaders = modrinthLoaders(item.kind, { loader })
    const key = loaders.join(',')
    const g = groups.get(key) ?? { loaders, items: [] }
    g.items.push(item)
    groups.set(key, g)
  }
  return [...groups.values()]
}

/** Projects the spec pins to an exact version: they never show an update. */
function pinnedInSpec(spec: ServerSpec) {
  const pinned = new Set<string>()
  for (const c of spec.content) if ('modrinth' in c && c.version) pinned.add(c.modrinth)
  return pinned
}

/**
 * Which locked items might have an update, as the `upgrade` list for a plan. An empty list
 * means nothing has (no plan needed); null means the source can't check in bulk, so the full
 * plan has to decide.
 *
 * A Modrinth item has no update when the newest build Modrinth picks, asking channel by
 * channel in the plan's own order, is the locked one. Anything else (a newer build, no
 * answer, no SHA-512 in the lockfile) is left to the plan. Hangar and Vanilla Tweaks items
 * have no bulk check, so they always go to the plan; URL items are never checked.
 */
export async function updateCandidates(
  lock: Lock,
  spec: ServerSpec,
  modrinth: ContentProvider,
): Promise<string[] | null> {
  if (!modrinth.latestByHashes) return null
  const pinned = pinnedInSpec(spec)
  const candidates: string[] = []
  const checkable: LockedItem[] = []
  for (const l of lock.content) {
    if (l.source === 'url') continue
    if (l.source !== 'modrinth') {
      candidates.push(l.projectId)
      continue
    }
    if (pinned.has(l.slug) || pinned.has(l.projectId)) continue
    if (l.sha512) checkable.push(l)
    else candidates.push(l.projectId)
  }
  const minecraft = spec.loader.minecraft
  for (const { loaders, items } of byLoaders(checkable, spec.loader.type)) {
    let left = items
    for (const channel of CHANNELS) {
      if (!left.length) break
      const answers = await modrinth.latestByHashes(
        left.map((l) => l.sha512!),
        { loaders, minecraft, channels: [channel] },
      )
      const unanswered: LockedItem[] = []
      for (const l of left) {
        const a = answers.get(l.sha512!)
        if (!a) unanswered.push(l)
        else if (a.versionId !== l.versionId) candidates.push(l.projectId)
      }
      left = unanswered
    }
    // Nothing matched on any channel: the plan says why (or finds it another way).
    candidates.push(...left.map((l) => l.projectId))
  }
  return [...new Set(candidates)]
}

/** The ids the plan will resolve from the lockfile, to fetch in bulk before it runs. */
export function lockedModrinth(lock: Lock, except: readonly string[] = []) {
  const items = lock.content.filter((l) => l.source === 'modrinth' && !except.includes(l.projectId))
  return { projects: items.map((l) => l.projectId), versions: items.map((l) => l.versionId) }
}

/**
 * The Modrinth items the spec asks for whose locked file has no build at all for another
 * Minecraft version, worded as the plan words it. Switched-off items are left out. Dependencies are left to the plan, since a
 * new build may no longer need them. null when the bulk check can't tell (no bulk source, or
 * an item without a SHA-512), so the full plan has to decide. An empty list only means every
 * asked-for item has a build: dependencies, pins and other sources still need the plan.
 */
export async function missingBuilds(
  lock: Lock,
  spec: ServerSpec,
  minecraft: string,
  modrinth: ContentProvider,
): Promise<string[] | null> {
  if (!modrinth.latestByHashes) return null
  // A switched-off item without a build only warns in the plan, so it doesn't count here.
  const asked = new Set(
    spec.content.flatMap((c) => ('modrinth' in c && c.enabled !== false ? [c.modrinth] : [])),
  )
  const items = lock.content.filter(
    (l) => l.source === 'modrinth' && (asked.has(l.projectId) || asked.has(l.slug)),
  )
  if (items.some((l) => !l.sha512)) return null
  const loader = spec.loader.type
  const missing: string[] = []
  for (const { loaders, items: group } of byLoaders(items, loader)) {
    const answers = await modrinth.latestByHashes(
      group.map((l) => l.sha512!),
      { loaders, minecraft },
    )
    for (const l of group) {
      if (answers.has(l.sha512!)) continue
      const on = l.kind === 'mod' ? `${loader} on ` : l.kind === 'plugin' ? 'Paper on ' : ''
      missing.push(`${l.title} has no version for ${on}Minecraft ${minecraft}.`)
    }
  }
  return missing
}
