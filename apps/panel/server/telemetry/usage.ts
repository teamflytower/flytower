/**
 * The facts in a usage summary (#412), gathered from the database and the machine. Only counts,
 * versions and yes/no: never a name, address, content list or anything typed into the panel.
 * docs/telemetry.md lists every field.
 */
import { and, count, eq, gte, inArray } from 'drizzle-orm'
import { telemetryChannel, type TelemetryFeature } from '@flytower/protocol'
import { schema, type DbOrTx } from '../db'
import { getSetting } from '../settings'
import type { UsageFacts } from './service'

export interface MachineFacts {
  version: string
  /** The system helper's version, or null when it couldn't be reached. */
  agent: string | null
  /** The text of /etc/os-release, or null. */
  osRelease: string | null
  arch: string
  cores: number
  memoryBytes: number
  now: number
}

const DAY_MS = 24 * 60 * 60_000

/** "debian 13" from os-release's ID and VERSION_ID; "linux" when there's none. */
export function osWord(osRelease: string | null): string {
  const field = (key: string) =>
    osRelease ? (new RegExp(`^${key}="?([^"\\n]*)"?$`, 'm').exec(osRelease)?.[1] ?? '') : ''
  const word = `${field('ID')} ${field('VERSION_ID')}`
    .toLowerCase()
    .replace(/[^a-z0-9._ -]/g, '')
    .trim()
    .slice(0, 64)
  return word || 'linux'
}

/** A version-like word, or null: anything else a field could hold is left out. */
const plain = (v: string | null | undefined, max = 64) =>
  v && /^[A-Za-z0-9._+-]+$/.test(v) ? v.slice(0, max) : null

/** Which features are in use, from what's switched on. */
export function featuresInUse(db: DbOrTx): TelemetryFeature[] {
  const out = new Set<TelemetryFeature>()
  const servers = db.select().from(schema.servers).all()
  for (const s of servers) {
    if (s.backupSchedule) out.add('backups.scheduled')
    if (s.offsiteTarget !== null) out.add('backups.offsite')
    if (s.pack) out.add('modpack')
    if (s.probe) out.add('probe')
    if (s.publicPage?.enabled) out.add('public-page')
    if (s.stats?.enabled !== false) out.add('stats')
    if (s.map?.enabled) out.add('map')
    if (s.hostname) out.add('hostnames')
    if (s.discordRelay) out.add('discord.chat')
  }
  if (getSetting(db, 'backups.key')) out.add('backups.encrypted')
  if (getSetting(db, 'router')?.enabled) out.add('router')
  if (getSetting(db, 'discord.app')) out.add('discord.app')
  if (getSetting(db, 'discord.chat')?.enabled) out.add('discord.chat')
  if (getSetting(db, 'connect.box')) out.add('connect')
  if (getSetting(db, 'experiments')?.enabled) out.add('experiments')
  const branding = getSetting(db, 'branding')
  if (branding && Object.keys(branding).length) out.add('branding')
  if (db.select({ id: schema.notifyChannels.id }).from(schema.notifyChannels).limit(1).get()) {
    out.add('notifications')
  }
  if (db.select({ id: schema.schedules.id }).from(schema.schedules).limit(1).get()) {
    out.add('schedules')
  }
  if (db.select({ id: schema.apiKeys.id }).from(schema.apiKeys).limit(1).get()) {
    out.add('api-keys')
  }
  const people =
    db.select({ n: count() }).from(schema.users).where(eq(schema.users.kind, 'person')).get()?.n ??
    0
  if (people > 1) out.add('people')
  return [...out].sort()
}

export function usageFacts(db: DbOrTx, m: MachineFacts): UsageFacts {
  const since = new Date(m.now - DAY_MS)
  const servers = db
    .select({
      loader: schema.servers.loader,
      mcVersion: schema.servers.mcVersion,
      loaderVersion: schema.servers.loaderVersion,
      javaMajor: schema.servers.javaMajor,
    })
    .from(schema.servers)
    .all()
    .slice(0, 200)
  const crashes =
    db
      .select({ n: count() })
      .from(schema.serverEvents)
      .where(
        and(
          inArray(schema.serverEvents.kind, ['crash', 'oom', 'crash-loop']),
          gte(schema.serverEvents.at, since),
        ),
      )
      .get()?.n ?? 0
  const failedJobs =
    db
      .select({ n: count() })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.state, 'failed'), gte(schema.jobs.createdAt, since)))
      .get()?.n ?? 0
  return {
    version: plain(m.version) ?? '0.0.0-dev',
    channel: telemetryChannel(m.version),
    agent: plain(m.agent),
    os: osWord(m.osRelease),
    arch: plain(m.arch, 16) ?? 'unknown',
    cores: Math.max(1, Math.min(4096, m.cores)),
    memoryGb: Math.round(m.memoryBytes / 1024 ** 3),
    servers: servers.map((s) => ({
      type: s.loader,
      minecraft: plain(s.mcVersion, 32) ?? 'unknown',
      loader: s.loader === 'vanilla' ? null : plain(s.loaderVersion),
      java: Math.max(8, Math.min(99, s.javaMajor)),
    })),
    features: featuresInUse(db),
    crashes: Math.min(crashes, 1_000_000),
    failedJobs: Math.min(failedJobs, 1_000_000),
  }
}
