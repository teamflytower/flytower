/**
 * The metrics history: once a minute, each running server's CPU, memory, players and tick
 * time, and the machine's CPU, memory and disk. Kept for a week. Stopped servers write
 * nothing, so their charts show gaps rather than zeros.
 */
import { readFile, statfs } from 'node:fs/promises'
import { cpus } from 'node:os'
import { and, gte, lt, sql } from 'drizzle-orm'
import { schema, type Db } from '../db'
import type { Result } from '@flytower/protocol'
import type { AgentCall } from '../jobs/runner'
import { parseList } from '../players'

export const MACHINE = '*'
export const KEEP_SECONDS = 7 * 24 * 3600

export interface MachineReading {
  /** Cumulative CPU time, busy and total, in any unit (jiffies from /proc/stat). */
  cpuBusy: number
  cpuTotal: number
  memUsedMb: number
  memTotalMb: number
  diskUsedMb: number | null
  diskTotalMb: number | null
}

export interface MetricsDeps {
  db: Db
  agent: AgentCall
  names: () => string[]
  /** Runs a console command quietly and returns the reply. */
  rcon: (server: string, command: string) => Promise<string>
  /**
   * The server's figures over the last minute from flytower-probe, or null when it has none
   * current; then `tick query` is asked for the tick times instead.
   */
  probeFigures?: (server: string) => ProbeFigures | null
  machine: () => Promise<MachineReading>
  cores?: number
  now?: () => Date
  /**
   * Called after each sample with which servers are running (servers the agent didn't answer
   * for are left out) and the machine's reading, for notifications.
   */
  onSample?: (sample: {
    active: Record<string, boolean>
    machine: MachineReading | null
    /** For each running server, whether its console answered. */
    answered: Record<string, boolean>
  }) => void
}

/** A minute of a server's figures from flytower-probe. Times are in milliseconds. */
export interface ProbeFigures {
  mspt: number
  p95: number
  p99: number
  heapMb: number
  heapMaxMb: number
  /** Garbage collection pauses since the last sample, and their total time. */
  gcPauses: number
  gcMs: number
}

/** Tick times from `tick query`, in milliseconds. */
export interface TickQuery {
  mspt: number
  p95: number | null
  p99: number | null
}

const msOf = (reply: string, label: RegExp): number | null => {
  const m = reply.match(label)
  if (!m) return null
  const ms = Number(m[1]!.replace(',', '.'))
  return Number.isFinite(ms) ? ms : null
}

/**
 * "Average time per tick: 3.2ms" from `tick query`, with the percentiles line ("P50: 2.9ms
 * P95: 4.5ms P99: 6.1ms") when the reply has one.
 */
export function parseTickQuery(reply: string): TickQuery | null {
  const mspt = msOf(reply, /Average time per tick:\s*([\d.,]+)\s*ms/i)
  if (mspt === null) return null
  return {
    mspt,
    p95: msOf(reply, /P95:\s*([\d.,]+)\s*ms/i),
    p99: msOf(reply, /P99:\s*([\d.,]+)\s*ms/i),
  }
}

/** The busy and total CPU time from the first line of /proc/stat. */
export function parseProcStat(text: string): { busy: number; total: number } | null {
  const line = text.split('\n').find((l) => l.startsWith('cpu '))
  if (!line) return null
  const n = line.trim().split(/\s+/).slice(1, 9).map(Number)
  if (n.length < 4 || n.some((x) => !Number.isFinite(x))) return null
  const total = n.reduce((a, b) => a + b, 0)
  const idle = n[3]! + (n[4] ?? 0) // idle + iowait
  return { busy: total - idle, total }
}

/** Used and total memory from /proc/meminfo, in MB. */
export function parseMeminfo(text: string): { usedMb: number; totalMb: number } | null {
  const kb = (key: string) => {
    const m = text.match(new RegExp(`^${key}:\\s+(\\d+) kB`, 'm'))
    return m ? Number(m[1]) : null
  }
  const total = kb('MemTotal')
  const available = kb('MemAvailable')
  if (total === null || available === null) return null
  return { usedMb: Math.round((total - available) / 1024), totalMb: Math.round(total / 1024) }
}

/** Reads the machine's figures from /proc and the disk holding `dir`. */
export async function readMachine(dir: string): Promise<MachineReading> {
  const [stat, mem, disk] = await Promise.all([
    readFile('/proc/stat', 'utf8').then(parseProcStat, () => null),
    readFile('/proc/meminfo', 'utf8').then(parseMeminfo, () => null),
    statfs(dir).catch(() => null),
  ])
  const mb = (blocks: number, size: number) => Math.round((blocks * size) / 1024 / 1024)
  return {
    cpuBusy: stat?.busy ?? 0,
    cpuTotal: stat?.total ?? 0,
    memUsedMb: mem?.usedMb ?? 0,
    memTotalMb: mem?.totalMb ?? 0,
    diskUsedMb: disk ? mb(disk.blocks - disk.bfree, disk.bsize) : null,
    diskTotalMb: disk ? mb(disk.blocks, disk.bsize) : null,
  }
}

const round = (n: number, places = 1) => Math.round(n * 10 ** places) / 10 ** places

export class MetricsSampler {
  private cores: number
  private now: () => Date
  private prevServer = new Map<string, { cpuNs: number; at: number }>()
  private prevMachine: { busy: number; total: number } | null = null
  private lastPrune = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private busy = false
  /** The latest machine reading, for chart scales. */
  latest: MachineReading | null = null

  constructor(private deps: MetricsDeps) {
    this.cores = deps.cores ?? Math.max(1, cpus().length)
    this.now = deps.now ?? (() => new Date())
  }

  /** Samples now, then on every minute. */
  start() {
    if (this.timer) return
    const tick = () => {
      void this.sample().catch((err) => console.error('[flytower] metrics sample failed', err))
      const ms = this.now().getTime()
      this.timer = setTimeout(tick, 60_000 - (ms % 60_000) + 500)
    }
    tick()
  }

  stop() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /** Takes one sample and writes it. Returns the rows written. */
  async sample(): Promise<number> {
    if (this.busy) return 0
    this.busy = true
    try {
      return await this.take()
    } finally {
      this.busy = false
    }
  }

  private async take(): Promise<number> {
    const nowMs = this.now().getTime()
    const at = Math.floor(nowMs / 60_000) * 60
    const names = this.deps.names()
    const rows: (typeof schema.metrics.$inferInsert)[] = []
    const answered: Record<string, boolean> = {}

    const [usage, machine] = await Promise.all([
      names.length
        ? this.deps
            .agent('service.usage', { servers: names }, { timeoutMs: 10_000 })
            .then((r) => r.usage)
            .catch((err): Result<'service.usage'>['usage'] => {
              console.error('[flytower] reading server usage for metrics failed', err)
              return {}
            })
        : Promise.resolve<Result<'service.usage'>['usage']>({}),
      this.deps.machine().catch(() => null),
    ])

    await Promise.all(
      Object.entries(usage).map(async ([server, u]) => {
        if (!u.active) {
          this.prevServer.delete(server)
          return
        }
        let cpu: number | null = null
        const prev = this.prevServer.get(server)
        if (u.cpuNs !== null) {
          if (prev && u.cpuNs >= prev.cpuNs && nowMs > prev.at) {
            const pct = ((u.cpuNs - prev.cpuNs) / ((nowMs - prev.at) * 1e6 * this.cores)) * 100
            cpu = round(Math.min(100, Math.max(0, pct)))
          }
          this.prevServer.set(server, { cpuNs: u.cpuNs, at: nowMs })
        }
        const probed = this.deps.probeFigures?.(server) ?? null
        const [list, tick] = await Promise.all([
          this.deps.rcon(server, 'list').catch(() => ''),
          probed === null ? this.deps.rcon(server, 'tick query').catch(() => '') : '',
        ])
        const ticks = probed ?? parseTickQuery(tick)
        const ms = (v: number | null | undefined) => (v == null ? null : round(v, 2))
        answered[server] = list !== '' || tick !== ''
        rows.push({
          server,
          at,
          cpu,
          memMb: u.memoryBytes === null ? null : Math.round(u.memoryBytes / 1024 / 1024),
          players: parseList(list)?.count ?? null,
          mspt: ms(ticks?.mspt),
          msptP95: ms(ticks?.p95),
          msptP99: ms(ticks?.p99),
          heapMb: probed?.heapMb ?? null,
          heapMaxMb: probed?.heapMaxMb ?? null,
          gcPauses: probed?.gcPauses ?? null,
          gcMs: ms(probed?.gcMs),
        })
      }),
    )

    if (machine) {
      this.latest = machine
      let cpu: number | null = null
      const prev = this.prevMachine
      if (prev && machine.cpuTotal > prev.total && machine.cpuBusy >= prev.busy) {
        cpu = round(((machine.cpuBusy - prev.busy) / (machine.cpuTotal - prev.total)) * 100)
      }
      this.prevMachine = { busy: machine.cpuBusy, total: machine.cpuTotal }
      rows.push({
        server: MACHINE,
        at,
        cpu,
        memMb: machine.memUsedMb,
        diskMb: machine.diskUsedMb,
      })
    }

    if (rows.length) {
      this.deps.db.insert(schema.metrics).values(rows).onConflictDoNothing().run()
    }
    try {
      this.deps.onSample?.({
        active: Object.fromEntries(Object.entries(usage).map(([s, u]) => [s, u.active])),
        machine,
        answered,
      })
    } catch (err) {
      console.error('[flytower] after-sample hook failed', err)
    }
    if (nowMs - this.lastPrune > 3600_000) {
      this.lastPrune = nowMs
      this.prune(at)
    }
    return rows.length
  }

  /** Drops samples older than a week. */
  prune(at: number) {
    this.deps.db
      .delete(schema.metrics)
      .where(lt(schema.metrics.at, at - KEEP_SECONDS))
      .run()
  }
}

export const RANGES = {
  hour: { seconds: 3600, step: 60 },
  day: { seconds: 24 * 3600, step: 5 * 60 },
  week: { seconds: KEEP_SECONDS, step: 30 * 60 },
} as const
export type Range = keyof typeof RANGES

export interface Point {
  at: number
  cpu: number | null
  memMb: number | null
  players: number | null
  mspt: number | null
  /** The slowest 1 in 20 ticks (#419). */
  msptP95: number | null
  /** Java's heap in use (#420). */
  heapMb: number | null
  /** Garbage collection pause time a minute, in milliseconds. */
  gcMs: number | null
  diskMb: number | null
}

/**
 * A server's (or the machine's) history over a range, one point per step, oldest first.
 * Steps with no samples are all nulls, which the charts draw as gaps. CPU, memory, tick
 * time, heap, pauses and disk are averaged over each step; players is the most online at once.
 */
export function series(db: Db, server: string, range: Range, nowMs: number) {
  const { seconds, step } = RANGES[range]
  const end = Math.floor(nowMs / 1000 / step) * step
  const from = end - seconds + step
  const m = schema.metrics
  const bucket = sql<number>`(${m.at} / ${step}) * ${step}`.mapWith(Number)
  const rows = db
    .select({
      at: bucket,
      cpu: sql<number | null>`avg(${m.cpu})`.mapWith(Number),
      memMb: sql<number | null>`avg(${m.memMb})`.mapWith(Number),
      players: sql<number | null>`max(${m.players})`.mapWith(Number),
      mspt: sql<number | null>`avg(${m.mspt})`.mapWith(Number),
      msptP95: sql<number | null>`avg(${m.msptP95})`.mapWith(Number),
      heapMb: sql<number | null>`avg(${m.heapMb})`.mapWith(Number),
      gcMs: sql<number | null>`avg(${m.gcMs})`.mapWith(Number),
      diskMb: sql<number | null>`avg(${m.diskMb})`.mapWith(Number),
    })
    .from(m)
    .where(and(sql`${m.server} = ${server}`, gte(m.at, from)))
    .groupBy(bucket)
    .all()
  const byAt = new Map(rows.map((r) => [r.at, r]))
  const points: Point[] = []
  for (let at = from; at <= end; at += step) {
    const r = byAt.get(at)
    points.push({
      at,
      cpu: r?.cpu == null ? null : round(r.cpu),
      memMb: r?.memMb == null ? null : Math.round(r.memMb),
      players: r?.players ?? null,
      mspt: r?.mspt == null ? null : round(r.mspt, 2),
      msptP95: r?.msptP95 == null ? null : round(r.msptP95, 2),
      heapMb: r?.heapMb == null ? null : Math.round(r.heapMb),
      gcMs: r?.gcMs == null ? null : round(r.gcMs, 1),
      diskMb: r?.diskMb == null ? null : Math.round(r.diskMb),
    })
  }
  return { range, step, points }
}

/** Forgets a deleted server's history. */
export function forgetMetrics(db: Db, server: string) {
  db.delete(schema.metrics)
    .where(sql`${schema.metrics.server} = ${server}`)
    .run()
}

/** One minute of a running server's figures, for the servers overview. */
export interface RecentPoint {
  at: number
  cpu: number | null
  memMb: number | null
  mspt: number | null
}

/**
 * Every server's samples from the last hour, oldest first, for the live figures and the
 * tick-time line on the servers overview. Servers with no samples (stopped all hour) are
 * left out.
 */
export function recent(db: Db, nowMs: number): Record<string, RecentPoint[]> {
  const m = schema.metrics
  const from = Math.floor(nowMs / 1000) - RANGES.hour.seconds
  const rows = db
    .select({ server: m.server, at: m.at, cpu: m.cpu, memMb: m.memMb, mspt: m.mspt })
    .from(m)
    .where(and(sql`${m.server} <> ${MACHINE}`, gte(m.at, from)))
    .orderBy(m.at)
    .all()
  const out: Record<string, RecentPoint[]> = {}
  for (const { server, ...point } of rows) (out[server] ??= []).push(point)
  return out
}
