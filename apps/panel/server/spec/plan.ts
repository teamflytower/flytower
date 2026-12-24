/**
 * Works out what applying a spec would change, without changing anything. The result is
 * shown to the person first and then handed to apply unchanged.
 */
import { sleepAfterText, sleepMinutes } from '../../shared/sleep'
import {
  ACCEPTS,
  LOADERS,
  resolveAll,
  type ContentProvider,
  type LoaderId,
  type LoaderProvider,
  type ResolvedServer,
  type VanillaTweaksProvider,
  type ResolvedContent,
  type WantedContent,
} from '@flytower/providers'
import { isEnabled, mbToMemory, type PackRef, type ServerSpec } from '../../shared/spec'
import {
  describePublicPage,
  readPublicPage,
  samePublicPage,
  type PublicPage,
} from '../../shared/public-page'
import {
  describeStats,
  readStatsSettings,
  sameStatsSettings,
  type StatsSettings,
} from '../../shared/stats-settings'
import {
  describeMap,
  readMapSettings,
  sameMapSettings,
  type MapSettings,
} from '../../shared/map-settings'
import { describeTrim, readTrimRules, sameTrimRules, type TrimRules } from '../../shared/trim-rules'
import { describeTask, sameTask, toTask, type TaskSpec } from '../../shared/schedules'
import type { schema } from '../db'
import { askedFor, contentDir, isContentPath, pathWhen, type Lock, type LockedItem } from './lock'

type ServerRow = typeof schema.servers.$inferSelect

export interface Change {
  area: 'content' | 'settings' | 'properties' | 'backups' | 'schedules'
  action: 'add' | 'update' | 'remove' | 'reinstall' | 'set' | 'disable' | 'enable'
  label: string
  from?: string
  to?: string
  /** Why a dependency is coming along. */
  note?: string
}

export interface Download extends ResolvedContent {
  path: string
  requiredBy: string[]
}

/** A content file switched on or off by renaming it, with nothing to download. */
export interface Rename {
  from: string
  to: string
  kind: LockedItem['kind']
  /** True when switching on. */
  enable: boolean
}

export interface SettingsChange {
  displayName?: string
  /** null clears it. */
  hostname?: string | null
  memoryMb?: number
  port?: number
  properties: Record<string, string>
  backups?: {
    schedule: string | null
    timezone: string
    keep: { last: number; daily: number; weekly: number }
  }
  /** Off-site storage to copy backups to; null for none. */
  offsiteTarget?: number | null
  restartWhenUnresponsive?: boolean
  /** The modpack followed; null for none. */
  pack?: PackRef | null
  /** Whether flytower-probe times every tick. */
  probe?: boolean
  /** Minutes with nobody on before the server sleeps; null turns it off. */
  sleepAfter?: number | null
  /** The whole list of scheduled tasks, in order, when it changes. */
  schedules?: TaskSpec[]
  /** The time zone schedules are read in. */
  timezone?: string
  /** The public status page. */
  publicPage?: PublicPage
  /** Player stats settings. */
  stats?: StatsSettings
  /** Web map settings. */
  map?: MapSettings
  /** What "Trim unused chunks" keeps. Never needs a restart. */
  trim?: TrimRules
  content: ServerSpec['content']
}

/** A new server jar (and maybe Java) to install. */
export interface ServerChange extends ResolvedServer {
  loader: LoaderId
  minecraft: string
}

export interface Plan {
  server: string
  changes: Change[]
  /** Anything here stops apply. */
  problems: string[]
  /** Worth knowing before applying, but doesn't stop it. */
  warnings: string[]
  restart: boolean
  /**
   * Only datapacks were switched on or off: a running server reloads them instead of
   * restarting. Never set alongside restart.
   */
  reload?: boolean
  backup: boolean
  downloadBytes: number
  unmanaged: string[]
  /** What apply does; not shown as-is. */
  work: {
    downloads: Download[]
    /** Files switched on or off by renaming. */
    renames?: Rename[]
    /** Paths to take away (removed, or replaced by an update). */
    removals: string[]
    /** The lockfile once applied; new items get their SHA-256 when downloaded. */
    lock: Lock
    settings: SettingsChange
    /** Set when the Minecraft version or loader changes. */
    server?: ServerChange
  }
}

export interface PlanInput {
  row: ServerRow
  props: Record<string, string>
  lock: Lock
  spec: ServerSpec
  levelName: string
  /** Which locked paths are really on disk. */
  exists: (path: string) => Promise<boolean>
  unmanaged: string[]
  /** Ports other servers use, for the clash check. */
  otherPorts: { name: string; port: number; rconPort: number; hostname?: string | null }[]
  /** Projects (ids or slugs) allowed to move to a newer version, or true for all. */
  upgrade?: true | string[]
  modrinth: ContentProvider
  vanillatweaks?: VanillaTweaksProvider
  hangar?: ContentProvider
  /** The server's scheduled tasks as they stand. */
  tasks?: TaskSpec[]
  /** Off-site storage that backups can be copied to. */
  offsiteTargets?: { id: number; name: string }[]
  /** Why this server can't have that much memory, if it can't. */
  memoryProblem?: (memoryMb: number) => string | null
  /** Needed to change the Minecraft version or loader. */
  loaders?: Record<LoaderId, LoaderProvider>
  /** Whether a datapack on disk changes world generation, so switching it needs a restart. */
  isWorldgen?: (path: string) => Promise<boolean>
  /** Whether hostname routing is on, which sleeping servers need to be woken. */
  routing?: boolean
  now?: () => Date
}

const lockedKey = (l: Pick<LockedItem, 'source' | 'projectId'>) => `${l.source}:${l.projectId}`

export function toWanted(item: ServerSpec['content'][number]): WantedContent {
  const off = isEnabled(item) ? {} : { optional: true }
  if ('modrinth' in item) {
    return { modrinth: item.modrinth, version: item.version, kind: item.kind, ...off }
  }
  if ('hangar' in item) return { hangar: item.hangar, version: item.version, ...off }
  if ('vanillatweaks' in item) {
    return { vanillatweaks: item.vanillatweaks, tweak: item.tweak, ...off }
  }
  return { url: item.url, sha256: item.sha256, kind: item.kind, filename: item.filename, ...off }
}

/** A lockfile entry as it is once switched on or off. */
function withState(l: LockedItem, enabled: boolean): LockedItem {
  const rest = { ...l, path: pathWhen(l.path, enabled) }
  delete rest.enabled
  return enabled ? rest : { ...rest, enabled: false }
}

/** "A", "A and B", "A, B and C". */
function listOf(names: string[]) {
  return names.length < 2
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

export async function makePlan(input: PlanInput): Promise<Plan> {
  const { row, spec } = input
  const changes: Change[] = []
  const problems: string[] = []

  if (spec.name !== row.name) {
    problems.push(`This spec is for "${spec.name}", not "${row.name}". Names can't change.`)
  }
  const server = await planServer(input, changes, problems)
  const settings: SettingsChange = { properties: {}, content: spec.content }
  planBasics(input, settings, changes, problems)
  planBackups(input, settings, changes, problems)
  planFeatures(input, settings, changes)
  planSchedules(input, settings, changes)
  const sleepWarnings = planSleep(input, settings, changes)
  const content = await planContent(input, changes, problems)

  const { downloads, removals, renames, nextLock } = content
  const warnings = [...content.warnings, ...sleepWarnings]
  const contentChanged = downloads.length > 0 || removals.length > 0
  const renamesNeedRestart = renames.some((r) => r.kind !== 'datapack') || content.worldgenSwitched
  const restart =
    contentChanged ||
    renamesNeedRestart ||
    server !== undefined ||
    settings.memoryMb !== undefined ||
    settings.port !== undefined ||
    Object.keys(settings.properties).length > 0
  return {
    server: row.name,
    changes,
    problems: [...new Set(problems)],
    warnings: [...new Set(warnings)],
    restart,
    ...(!restart && renames.length ? { reload: true } : {}),
    backup: contentChanged || server !== undefined,
    downloadBytes: downloads.reduce((n, d) => n + (d.size ?? 0), 0),
    unmanaged: input.unmanaged,
    work: {
      downloads,
      ...(renames.length ? { renames } : {}),
      removals: [...new Set(removals)],
      lock: {
        version: 1,
        updatedAt: (input.now?.() ?? new Date()).toISOString(),
        content: nextLock,
      },
      settings,
      ...(server ? { server } : {}),
    },
  }
}

/** Display name, memory, port, address, server.properties and recovery. */
function planBasics(
  input: PlanInput,
  settings: SettingsChange,
  changes: Change[],
  problems: string[],
) {
  const { row, props, spec } = input
  if (spec.displayName !== undefined && spec.displayName !== row.displayName) {
    settings.displayName = spec.displayName
    changes.push({
      area: 'settings',
      action: 'set',
      label: 'Display name',
      from: row.displayName,
      to: spec.displayName,
    })
  }
  if (spec.memory !== undefined && spec.memory !== row.memoryMb) {
    const tooBig = input.memoryProblem?.(spec.memory)
    if (tooBig) problems.push(tooBig)
    settings.memoryMb = spec.memory
    changes.push({
      area: 'settings',
      action: 'set',
      label: 'Memory',
      from: mbToMemory(row.memoryMb),
      to: mbToMemory(spec.memory),
    })
  }
  if (spec.port !== undefined && spec.port !== row.port) {
    const clash = input.otherPorts.find(
      (o) => o.name !== row.name && (o.port === spec.port || o.rconPort === spec.port),
    )
    if (clash || spec.port === row.rconPort) {
      problems.push(
        `Port ${spec.port} is already used${clash ? ` by ${clash.name}` : ' for RCON'}.`,
      )
    } else {
      settings.port = spec.port
      changes.push({
        area: 'settings',
        action: 'set',
        label: 'Port',
        from: String(row.port),
        to: String(spec.port),
      })
    }
  }
  if (spec.hostname !== undefined && spec.hostname !== row.hostname) {
    const clash = spec.hostname
      ? input.otherPorts.find((o) => o.name !== row.name && o.hostname === spec.hostname)
      : undefined
    if (clash) {
      problems.push(`${spec.hostname} is already ${clash.name}'s address.`)
    } else {
      settings.hostname = spec.hostname
      changes.push({
        area: 'settings',
        action: row.hostname ? (spec.hostname ? 'set' : 'remove') : 'add',
        label: 'Address',
        from: row.hostname ?? undefined,
        to: spec.hostname ?? undefined,
      })
    }
  }
  for (const [key, raw] of Object.entries(spec.properties)) {
    const value = String(raw)
    if (props[key] === value) continue
    settings.properties[key] = value
    changes.push({
      area: 'properties',
      action: props[key] === undefined ? 'add' : 'set',
      label: key,
      from: props[key],
      to: value,
    })
  }
  if (spec.pack !== undefined && JSON.stringify(spec.pack) !== JSON.stringify(row.pack ?? null)) {
    settings.pack = spec.pack
    changes.push({
      area: 'settings',
      action: spec.pack ? (row.pack ? 'set' : 'add') : 'remove',
      label: 'Modpack followed',
      from: row.pack ? `${row.pack.modrinth} (${row.pack.version})` : undefined,
      to: spec.pack ? `${spec.pack.modrinth} (${spec.pack.version})` : undefined,
    })
  }
  if (spec.recovery && spec.recovery.restartWhenUnresponsive !== row.restartWhenUnresponsive) {
    settings.restartWhenUnresponsive = spec.recovery.restartWhenUnresponsive
    changes.push({
      area: 'settings',
      action: 'set',
      label: 'Restart when not responding',
      from: row.restartWhenUnresponsive ? 'On' : 'Off',
      to: spec.recovery.restartWhenUnresponsive ? 'On' : 'Off',
    })
  }
  if (spec.probe !== undefined && spec.probe !== row.probe) {
    settings.probe = spec.probe
    changes.push({
      area: 'settings',
      action: 'set',
      label: 'Tick probe',
      from: row.probe ? 'On' : 'Off',
      to: spec.probe ? 'On' : 'Off',
      note: 'From the next restart',
    })
  }
}

/** Sleep when empty (#385). Returns warnings: a sleeping server needs the router to wake it. */
function planSleep(input: PlanInput, settings: SettingsChange, changes: Change[]): string[] {
  const { row, spec } = input
  if (spec.sleep === undefined) return []
  const next = spec.sleep ? sleepMinutes(spec.sleep.after) : null
  const hostname = spec.hostname === undefined ? row.hostname : spec.hostname
  const warnings =
    next && (!hostname || input.routing === false)
      ? ["Players can't wake it yet: it needs an address, with One address for every server on."]
      : []
  if (next === (row.sleepAfter ?? null)) return warnings
  settings.sleepAfter = next
  changes.push({
    area: 'settings',
    action: next ? (row.sleepAfter ? 'set' : 'add') : 'remove',
    label: 'Sleep when empty',
    from: row.sleepAfter ? `After ${sleepAfterText(row.sleepAfter)}` : 'Off',
    to: next ? `After ${sleepAfterText(next)}` : 'Off',
  })
  return warnings
}

/** The backup schedule, how many are kept, and where off-site copies go. */
function planBackups(
  input: PlanInput,
  settings: SettingsChange,
  changes: Change[],
  problems: string[],
) {
  const { row, spec } = input
  if (spec.backups) {
    const b = spec.backups
    const same =
      b.schedule === row.backupSchedule &&
      b.timezone === row.backupTz &&
      b.keep.last === row.keepLast &&
      b.keep.daily === row.keepDaily &&
      b.keep.weekly === row.keepWeekly
    if (!same) {
      settings.backups = b
      changes.push({
        area: 'backups',
        action: 'set',
        label: 'Backups',
        from: describeBackups(row.backupSchedule, row.backupTz, [
          row.keepLast,
          row.keepDaily,
          row.keepWeekly,
        ]),
        to: describeBackups(b.schedule, b.timezone, [b.keep.last, b.keep.daily, b.keep.weekly]),
      })
    }
    if (b.offsite !== undefined) {
      const targets = input.offsiteTargets ?? []
      const nameOf = (id: number | null) => targets.find((t) => t.id === id)?.name ?? 'None'
      const wanted =
        b.offsite === null
          ? null
          : (targets.find((t) => t.name.toLowerCase() === b.offsite!.toLowerCase())?.id ??
            undefined)
      if (wanted === undefined) {
        problems.push(
          targets.length
            ? `There's no off-site storage called "${b.offsite}". Use one of: ${targets.map((t) => t.name).join(', ')}.`
            : `There's no off-site storage called "${b.offsite}". Add it on the System page first.`,
        )
      } else if (wanted !== row.offsiteTarget) {
        settings.offsiteTarget = wanted
        changes.push({
          area: 'backups',
          action: 'set',
          label: 'Off-site copies',
          from: nameOf(row.offsiteTarget),
          to: nameOf(wanted),
        })
      }
    }
  }
}

/** The public page, player stats, the web map and trim rules: each is changed whole. */
function planFeatures(input: PlanInput, settings: SettingsChange, changes: Change[]) {
  const { row, spec } = input
  if (spec.public) {
    const was = readPublicPage(row.publicPage)
    if (!samePublicPage(was, spec.public)) {
      settings.publicPage = spec.public
      const from = describePublicPage(was)
      const to = describePublicPage(spec.public)
      changes.push({
        area: 'settings',
        action: 'set',
        label: 'Public page',
        from,
        // The summary can read the same when only the description changed.
        to: to === from ? `${to}, updated` : to,
      })
    }
  }

  if (spec.stats) {
    const was = readStatsSettings(row.stats)
    if (!sameStatsSettings(was, spec.stats)) {
      settings.stats = spec.stats
      changes.push({
        area: 'settings',
        action: 'set',
        label: 'Player stats',
        from: describeStats(was),
        to: describeStats(spec.stats),
      })
    }
  }

  if (spec.map) {
    const was = readMapSettings(row.map)
    if (!sameMapSettings(was, spec.map)) {
      settings.map = spec.map
      changes.push({
        area: 'settings',
        action: 'set',
        label: 'Web map',
        from: describeMap(was),
        to: describeMap(spec.map),
      })
    }
  }

  if (spec.world?.trim) {
    const was = readTrimRules(row.trim)
    if (!sameTrimRules(was, spec.world.trim)) {
      settings.trim = spec.world.trim
      const from = describeTrim(was)
      const to = describeTrim(spec.world.trim)
      changes.push({
        area: 'settings',
        action: 'set',
        label: 'Trim rules',
        from,
        // The summary can read the same when only a value changed.
        to: to === from ? `${to}, updated` : to,
      })
    }
  }
}

/** The files a content change needs, and the lockfile once it's done. */
interface ContentWork {
  downloads: Download[]
  removals: string[]
  renames: Rename[]
  nextLock: LockedItem[]
  warnings: string[]
  /** Datapacks switched off whose zip changes world generation. */
  worldgenOff: string[]
  /** Whether any datapack switched on or off changes world generation. */
  worldgenSwitched: boolean
}

/** Resolves the spec's content against the lockfile and works out the files to change. */
async function planContent(
  input: PlanInput,
  changes: Change[],
  problems: string[],
): Promise<ContentWork> {
  const resolved = await resolveContent(input, problems)
  const work: ContentWork = {
    downloads: [],
    removals: [],
    renames: [],
    nextLock: [],
    warnings: resolved.warnings,
    worldgenOff: [],
    worldgenSwitched: false,
  }
  const before = new Map(input.lock.content.map((l) => [lockedKey(l), l]))
  await planResolved(input, resolved.items, before, work, changes, problems)
  await keepSwitchedOff(input, resolved.items, before, work, changes)
  for (const old of before.values()) {
    work.removals.push(old.path)
    changes.push({ area: 'content', action: 'remove', label: old.title, from: old.versionNumber })
  }
  warnAboutSwitchingOff(work)
  return work
}

/** What switching mods and world generation datapacks off can do to a world. */
function warnAboutSwitchingOff(work: ContentWork) {
  const modsOff = work.renames
    .filter((r) => !r.enable && r.kind === 'mod')
    .map((r) => work.nextLock.find((l) => l.path === r.to)?.title ?? r.to)
  if (modsOff.length) {
    work.warnings.push(
      `Switching off ${listOf(modsOff)} can lose any blocks, items or creatures ${modsOff.length === 1 ? 'it adds' : 'they add'}: Minecraft drops what it doesn't recognise when the world next loads. Take a backup first if you might switch ${modsOff.length === 1 ? 'it' : 'them'} back on.`,
    )
  }
  for (const title of work.worldgenOff) {
    work.warnings.push(
      `${title} changes world generation. Land already made with it stays as it is, and new land may not line up at the edges.`,
    )
  }
}

/**
 * Resolves the spec's content for the loader and Minecraft version it asks for, keeping the
 * locked builds unless they're being upgraded.
 */
async function resolveContent(input: PlanInput, problems: string[]) {
  const { row, lock, spec } = input
  const target = { loader: spec.loader.type, minecraft: spec.loader.minecraft }
  const newGame = target.loader !== row.loader || target.minecraft !== row.mcVersion
  const accepts: readonly string[] = ACCEPTS[target.loader]
  for (const item of spec.content) {
    const kind = item.kind
    if (kind && !accepts.includes(kind)) {
      problems.push(`A ${target.loader} server can't run ${kind}s.`)
    }
  }
  // A new Minecraft version or loader needs every item's build for it, not the locked one.
  const upgrading = (l: LockedItem) =>
    newGame ||
    input.upgrade === true ||
    (input.upgrade ?? []).some((u) => u === l.projectId || u === l.slug)
  const pinnedBy = new Map<string, string>()
  for (const l of lock.content) {
    if (l.source === 'url' || upgrading(l)) continue
    pinnedBy.set(l.projectId, l.versionId)
    pinnedBy.set(l.slug, l.versionId)
  }
  const resolved = await resolveAll(spec.content.map(toWanted), target, input.modrinth, {
    pinned: (p) => pinnedBy.get(p),
    vanillatweaks: input.vanillatweaks,
    hangar: input.hangar,
  })
  problems.push(...resolved.problems)
  for (const item of resolved.items) {
    if (!accepts.includes(item.kind)) {
      problems.push(`${item.title} is a ${item.kind}, which a ${target.loader} server can't run.`)
    }
  }

  return resolved
}

type Resolved = Awaited<ReturnType<typeof resolveAll>>['items'][number]

/** Switches a file on or off by renaming it. */
async function switchFile(
  input: PlanInput,
  work: ContentWork,
  changes: Change[],
  from: LockedItem,
  item: { title: string },
  enable: boolean,
  note?: string,
) {
  work.renames.push({ from: from.path, to: pathWhen(from.path, enable), kind: from.kind, enable })
  changes.push({
    area: 'content',
    action: enable ? 'enable' : 'disable',
    label: item.title,
    note,
  })
  if (from.kind === 'datapack' && (await input.isWorldgen?.(from.path))) {
    work.worldgenSwitched = true
    if (!enable) work.worldgenOff.push(item.title)
  }
}

/** Each resolved item: kept, switched, reinstalled, updated or added. Takes it out of `before`. */
async function planResolved(
  input: PlanInput,
  items: Resolved[],
  before: Map<string, LockedItem>,
  work: ContentWork,
  changes: Change[],
  problems: string[],
) {
  for (const item of items) {
    const base = `${contentDir(item.kind, input.levelName)}/${item.filename}`
    if (!isContentPath(base)) {
      problems.push(
        `${item.title} has an unusual file name ("${item.filename}"), so it can't be installed.`,
      )
      continue
    }
    const path = pathWhen(base, item.enabled)
    const old = before.get(lockedKey(item))
    before.delete(lockedKey(item))
    const note = item.requiredBy.length
      ? item.enabled
        ? `Needed by ${item.requiredBy.join(', ')}`
        : `Switched off with ${listOf(item.requiredBy)}`
      : undefined
    const locked: LockedItem = {
      source: item.source,
      projectId: item.projectId,
      slug: item.slug,
      title: item.title,
      versionId: item.versionId,
      versionNumber: item.versionNumber,
      kind: item.kind,
      path,
      url: item.url,
      sha256: item.hash?.algorithm === 'sha256' ? item.hash.value : '',
      ...(item.hash?.algorithm === 'sha512' ? { sha512: item.hash.value } : {}),
      size: item.size,
      requiredBy: item.requiredBy,
      ...(item.enabled ? {} : { enabled: false as const }),
    }
    if (old && old.versionId === item.versionId && pathWhen(old.path, true) === base) {
      if (await input.exists(old.path)) {
        work.nextLock.push({ ...withState(old, item.enabled), requiredBy: item.requiredBy })
        if (old.path !== path)
          await switchFile(
            input,
            work,
            changes,
            old,
            item,
            item.enabled,
            item.asked ? undefined : note,
          )
        continue
      }
      changes.push({
        area: 'content',
        action: 'reinstall',
        label: item.title,
        to: item.versionNumber,
        note: item.enabled ? 'The file is missing' : 'The file is missing; it stays switched off',
      })
    } else if (old) {
      work.removals.push(old.path)
      const switched = (old.enabled !== false) !== item.enabled
      changes.push({
        area: 'content',
        action: 'update',
        label: item.title,
        from: old.versionNumber,
        to: item.versionNumber,
        note:
          [note, switched ? (item.enabled ? 'switched on' : 'switched off') : undefined]
            .filter(Boolean)
            .join(', ') || (item.enabled ? undefined : 'Stays switched off'),
      })
    } else {
      changes.push({
        area: 'content',
        action: 'add',
        label: item.title,
        to: item.versionNumber,
        note: note ?? (item.enabled ? undefined : 'Switched off'),
      })
    }
    const byHand = [base, pathWhen(base, false)].find((p) => input.unmanaged.includes(p))
    if (byHand) {
      problems.push(
        `${byHand} is already there, added by hand. Remove it first, or leave ${item.title} out.`,
      )
    }
    work.downloads.push({ ...item, path, requiredBy: item.requiredBy })
    work.nextLock.push(locked)
  }
}

/**
 * A switched-off item with nothing to resolve to (say, no build for a new Minecraft yet) keeps
 * its old file, and so do dependencies only it needs, until it's switched on or removed. Takes
 * them out of `before`.
 */
async function keepSwitchedOff(
  input: PlanInput,
  items: Resolved[],
  before: Map<string, LockedItem>,
  work: ContentWork,
  changes: Change[],
) {
  const failedOff = input.spec.content.filter(
    (c) => !isEnabled(c) && !items.some((i) => i.asked && askedFor(c, i)),
  )
  const kept = new Set<LockedItem>()
  for (const old of before.values()) if (failedOff.some((c) => askedFor(c, old))) kept.add(old)
  for (let grew = kept.size > 0; grew;) {
    grew = false
    const titles = new Set([...kept].map((k) => k.title))
    for (const old of before.values()) {
      if (kept.has(old) || !old.requiredBy.length) continue
      if (old.requiredBy.every((t) => titles.has(t))) {
        kept.add(old)
        grew = true
      }
    }
  }
  for (const old of kept) {
    before.delete(lockedKey(old))
    work.nextLock.push(withState(old, false))
    if (old.enabled !== false && (await input.exists(old.path))) {
      await switchFile(input, work, changes, old, old, false)
    }
  }
}

/**
 * Works out a Minecraft version or loader change: the jar to install, the Java it needs,
 * and whether it's allowed (worlds only go forwards).
 */
async function planServer(
  input: PlanInput,
  changes: Change[],
  problems: string[],
): Promise<ServerChange | undefined> {
  const { row, spec } = input
  const want = spec.loader
  const mcChanged = want.minecraft !== row.mcVersion
  const loaderChanged = want.type !== row.loader
  // Left as it was while Minecraft moves on, the loader version follows to the newest.
  const keptLoaderVersion = !want.version || want.version === row.loaderVersion
  const versioned = want.type !== 'vanilla'
  const loaderVersionChanged = versioned && !keptLoaderVersion
  if (!mcChanged && !loaderChanged && !loaderVersionChanged) return undefined

  const provider = input.loaders?.[want.type]
  if (!provider) {
    problems.push("Changing the Minecraft version or loader isn't available here.")
    return undefined
  }
  const { name } = LOADERS[want.type]

  if (mcChanged) {
    const versions = (await provider.minecraftVersions({ includeSnapshots: true })).map((v) => v.id)
    const to = versions.indexOf(want.minecraft)
    const from = versions.indexOf(row.mcVersion)
    if (to < 0) {
      problems.push(`${name} doesn't have Minecraft ${want.minecraft}.`)
      return undefined
    }
    // Newest first, so a bigger index is older.
    if (from >= 0 && to > from) {
      problems.push(
        `Minecraft ${want.minecraft} is older than ${row.mcVersion}, and worlds can't safely go back. ` +
          'To go back, restore a backup made before the upgrade.',
      )
      return undefined
    }
  }

  const askVersion = versioned && !keptLoaderVersion ? want.version : undefined
  const resolved = await provider.resolve(want.minecraft, askVersion)

  if (mcChanged) {
    changes.push({
      area: 'settings',
      action: 'set',
      label: 'Minecraft',
      from: row.mcVersion,
      to: want.minecraft,
      note: 'The world is upgraded when the server starts',
    })
  }
  if (loaderChanged) {
    changes.push({
      area: 'settings',
      action: 'set',
      label: 'Loader',
      from: LOADERS[row.loader as LoaderId]?.name ?? row.loader,
      to: name,
    })
  }
  if (resolved.loaderVersion && resolved.loaderVersion !== row.loaderVersion) {
    changes.push({
      area: 'settings',
      action: row.loaderVersion ? 'set' : 'add',
      label: LOADERS[want.type].versionLabel ?? 'Loader version',
      from: row.loaderVersion ?? undefined,
      to: resolved.loaderVersion,
    })
  }
  if (resolved.install) {
    changes.push({
      area: 'settings',
      action: 'add',
      label: `${name} installer`,
      note: 'Runs once to fetch the game and its libraries',
    })
  }
  if (resolved.javaMajor !== row.javaMajor) {
    changes.push({
      area: 'settings',
      action: 'set',
      label: 'Java',
      from: String(row.javaMajor),
      to: String(resolved.javaMajor),
    })
  }
  if (!mcChanged && !loaderChanged && resolved.loaderVersion === row.loaderVersion) {
    return undefined
  }
  return { ...resolved, loader: want.type, minecraft: want.minecraft }
}

/** Lines for added and removed tasks, and the time zone. */
function planSchedules(input: PlanInput, settings: SettingsChange, changes: Change[]) {
  const { row, spec } = input
  if (spec.timezone !== undefined && spec.timezone !== row.timezone) {
    settings.timezone = spec.timezone
    changes.push({
      area: 'schedules',
      action: 'set',
      label: 'Time zone',
      from: row.timezone,
      to: spec.timezone,
    })
  }
  if (!spec.schedules) return
  const before = input.tasks ?? []
  const after = spec.schedules.map(toTask)
  const same = before.length === after.length && before.every((t, i) => sameTask(t, after[i]!))
  if (same) return
  settings.schedules = after
  const left = [...before]
  let listed = 0
  for (const t of after) {
    const i = left.findIndex((o) => sameTask(o, t))
    if (i >= 0) {
      left.splice(i, 1)
      continue
    }
    changes.push({ area: 'schedules', action: 'add', label: describeTask(t) })
    listed++
  }
  for (const t of left) {
    changes.push({ area: 'schedules', action: 'remove', label: describeTask(t) })
    listed++
  }
  if (!listed) changes.push({ area: 'schedules', action: 'set', label: 'Order of tasks' })
}

function describeBackups(schedule: string | null, tz: string, keep: number[]) {
  return `${schedule ? `${schedule} (${tz})` : 'off'}, keep ${keep.join('/')}`
}
