/**
 * The profiler (#423). flytower-probe records the server with Java Flight Recorder and writes
 * `.flytower-profiles/<id>.jfr` and a summary, `<id>.json`, in the server's folder. The
 * summary is the probe's work, and the probe runs as the server, so the panel checks every
 * field of it here before showing any of it.
 */
import { z } from 'zod'

/** Folder in each server's folder; backups skip it. */
export const PROFILES_DIR = '.flytower-profiles'
/** Recordings kept per server; the oldest go first. */
/** The first flytower-probe that can record a profile. */
export const PROFILER_PROBE = '1.1.1'

/** Whether a probe of this version can record: "dev" is a local build, so yes. */
export function probeCanProfile(version: string): boolean {
  if (version === 'dev') return true
  const have = version.split(/[.-]/).slice(0, 3).map(Number)
  const need = PROFILER_PROBE.split('.').map(Number)
  if (have.some(Number.isNaN)) return false
  for (let i = 0; i < 3; i++) {
    if ((have[i] ?? 0) !== need[i]) return (have[i] ?? 0) > need[i]!
  }
  return true
}

export const KEEP_PROFILES = 10
/** The largest summary the panel will read. */
export const MAX_SUMMARY_BYTES = 16 * 1024 * 1024
/** How long a recording can be, in seconds. */
export const PROFILE_SECONDS = [30, 60, 120, 300, 600] as const

export const ProfileIdPattern = /^[a-z0-9]{8,32}$/

const Count = z.number().int().min(0).max(1e12)
const Ms = z.number().min(0).max(1e9)
const Name = z.string().max(300)
const Kind = z.enum(['game', 'mod', 'plugin', 'library', 'java', 'flytower', 'thread'])

/** A call tree as parallel arrays, depth first, node 0 the root. */
const Tree = z
  .object({
    frame: z.array(z.number().int().min(-1)),
    parent: z.array(z.number().int().min(-1)),
    total: z.array(Count),
    self: z.array(Count),
  })
  .refine(
    (t) =>
      t.frame.length === t.parent.length &&
      t.frame.length === t.total.length &&
      t.frame.length === t.self.length &&
      t.frame.length >= 1 &&
      t.frame.length <= 100_000 &&
      // Depth first: every parent comes before its children.
      t.parent.every((p, i) => (i === 0 ? p === -1 : p >= 0 && p < i)),
    'not a call tree',
  )

export const ProfileReport = z
  .object({
    version: z.literal(1),
    id: z.string().regex(ProfileIdPattern),
    startedAt: z.number().int().min(0),
    seconds: Count,
    samples: Count,
    truncated: Count,
    intervalMs: Ms,
    java: Name,
    serverThread: Name,
    trees: z.object({ all: Tree, slow: Tree }),
    methods: z
      .array(z.object({ frame: z.number().int().min(0), self: Count, total: Count }))
      .max(200),
    frames: z.array(z.object({ name: Name, source: z.number().int().min(0) }).nullable()).max(1e6),
    sources: z
      .array(z.object({ name: Name, kind: Kind, file: Name, self: Count, total: Count }).strict())
      .max(5000),
    threads: z.array(z.object({ name: Name, samples: Count })).max(100),
    ticks: z.object({
      count: Count,
      slow: Count,
      slowMs: Ms,
      tps: Ms,
      mean: Ms,
      median: Ms,
      p95: Ms,
      max: Ms,
      perSecond: z.array(z.object({ count: Count, mean: Ms, max: Ms })).max(700),
    }),
    gc: z.object({
      count: Count,
      pauseMs: Ms,
      longestMs: Ms,
      collectors: z.array(z.object({ name: Name, count: Count, pauseMs: Ms })).max(20),
    }),
    allocation: z.array(z.object({ class: Name, mb: Ms })).max(100),
    locks: z.array(z.object({ class: Name, count: Count, ms: Ms })).max(100),
  })
  .refine(
    (r) =>
      [...r.trees.all.frame, ...r.trees.slow.frame, ...r.methods.map((m) => m.frame)].every(
        (f) => f === -1 || (f < r.frames.length && r.frames[f] !== null),
      ) && r.frames.every((f) => f === null || f.source < r.sources.length),
    'frames and sources must match',
  )
export type ProfileReport = z.infer<typeof ProfileReport>
export type ProfileSource = ProfileReport['sources'][number]
export type ProfileKind = z.infer<typeof Kind>

/** A recording as the list shows it. */
export interface ProfileEntry {
  id: string
  /** recording and saving come from the probe; ready once its summary is on disk. */
  state: 'starting' | 'recording' | 'saving' | 'ready' | 'failed'
  startedAt: number
  /** How long it was asked to run, while it runs. */
  seconds: number | null
  error: string | null
  /** The size of the .jfr, once saved. */
  bytes: number | null
  /** What it has seen so far, while recording. */
  live?: ProfileLive | null
}

/** A recording so far, as the probe sends it every two seconds. */
export interface ProfileLive {
  seconds: number
  samples: number
  ticks: {
    count: number
    meanMs: number
    maxMs: number
    slow: number
    recentMs: number
    recentMaxMs: number
  }
  sources: { name: string; kind: string; stack: number; self: number }[]
}

/** A new profile's id: time first, so they sort oldest to newest, then random. */
export function newProfileId(now = Date.now()): string {
  const random = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) =>
    (b % 36).toString(36),
  ).join('')
  return `${now.toString(36)}${random}`
}
