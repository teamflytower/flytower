/**
 * Scheduled tasks: each server's restarts, console commands, announcements and chunk trims,
 * armed on the cron timers and run one at a time per server, under the same lock as backups
 * and changes.
 */
import { asc, eq } from 'drizzle-orm'
import {
  BUSY_WAIT_MS,
  countsDown,
  describeTask,
  sameTask,
  type SchedulesView,
  type TaskSpec,
  type TaskView,
} from '../../shared/schedules'
import { schema, type Db } from '../db'
import type { Bus } from '../jobs/bus'
import type { Notifier } from '../notify/types'
import { RestartCancelled, runRestart, tellAll } from './restart'
import { CronTimers, nextRun } from './timers'

type Row = typeof schema.schedules.$inferSelect

export class ScheduleError extends Error {
  override name = 'ScheduleError'
}

/** A run that didn't happen, and whether that counts as a failure (`ok` false) or not (null). */
class Skipped extends Error {
  constructor(
    message: string,
    public ok: false | null,
  ) {
    super(message)
  }
}

export interface ScheduleDeps {
  db: Db
  timers?: CronTimers
  /** The per-server lock that backups, restores and spec changes take. */
  lock: {
    isBusy(server: string): boolean
    whenFree(server: string): Promise<void>
    lock(server: string): () => void
  }
  rcon: (server: string, command: string) => Promise<string>
  isRunning: (server: string) => Promise<boolean>
  /** The panel's normal restart; resolves once the server is running again. */
  restart: (server: string) => Promise<void>
  /**
   * Trims the server's unused chunks with its saved rules, as the World tab's job does, and
   * resolves with what it did. It takes the server's lock itself, before its first await, so
   * it is called only once the lock is free. Throws if the job fails.
   */
  trim?: (server: string) => Promise<string>
  /**
   * While a trim preview is looking at the server's world, a promise that settles when it
   * ends; otherwise null. A trim can't start during one, so a scheduled trim waits for it.
   */
  trimPreview?: (server: string) => Promise<unknown> | null
  notify?: Notifier
  /** Gets `schedules:<server>` with the server's tasks whenever a run starts or ends. */
  bus?: Bus
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  busyWaitMs?: number
  /** The colour for in-game messages, from the panel's branding. Defaults to gold. */
  colour?: () => string
}

/** What one run came to. `ok` is null when it was skipped. */
interface Outcome {
  ok: boolean | null
  result: string
  reply?: string | null
}

const MAX_REPLY = 4000

export class ScheduleService {
  private timers: CronTimers
  private now: () => number
  private sleep: (ms: number) => Promise<void>
  /** Task ids with a run in progress: their server, and how to call each off. */
  private running = new Map<number, { server: string; abort: AbortController }>()

  constructor(private deps: ScheduleDeps) {
    this.timers = deps.timers ?? new CronTimers()
    this.now = deps.now ?? Date.now
    this.sleep = deps.sleep ?? ((ms) => Bun.sleep(ms))
  }

  private rows(server?: string): (Row & { tz: string })[] {
    const q = this.deps.db
      .select({ s: schema.schedules, tz: schema.servers.timezone })
      .from(schema.schedules)
      .innerJoin(schema.servers, eq(schema.servers.name, schema.schedules.server))
    return (server ? q.where(eq(schema.schedules.server, server)) : q)
      .orderBy(asc(schema.schedules.server), asc(schema.schedules.position))
      .all()
      .map((r) => ({ ...r.s, tz: r.tz }))
  }

  /** Re-reads every task and arms the timers to match. Safe to call as often as you like. */
  sync() {
    this.timers.sync(
      this.rows().map((r) => ({
        key: `task:${r.id}`,
        cron: r.cron,
        tz: r.tz,
        leadMs: countsDown(r.kind) ? leadMs(r.warn) : 0,
        fire: (at: Date) => void this.run(r.id, at.getTime(), null),
      })),
    )
  }

  /** The server's time zone and tasks, with when each runs next and how it last went. */
  view(server: string): SchedulesView {
    const tz =
      this.deps.db
        .select({ tz: schema.servers.timezone })
        .from(schema.servers)
        .where(eq(schema.servers.name, server))
        .get()?.tz ?? 'UTC'
    return { timezone: tz, tasks: this.rows(server).map((r) => this.toView(r)) }
  }

  private toView(r: Row & { tz: string }): TaskView {
    let next = this.timers.next(`task:${r.id}`)
    if (!next) {
      try {
        next = nextRun(r.cron, r.tz, this.now())
      } catch {
        next = null
      }
    }
    return {
      id: r.id,
      kind: r.kind,
      cron: r.cron,
      text: r.text,
      warn: r.warn,
      skipWhenEmpty: r.skipWhenEmpty,
      nextRunAt: next?.toISOString() ?? null,
      lastRunAt: r.lastRunAt?.toISOString() ?? null,
      lastOk: r.lastOk,
      lastResult: r.lastResult,
      lastReply: r.lastReply,
      running: this.running.has(r.id),
    }
  }

  /** The server's tasks as specs, in order. */
  tasks(server: string): TaskSpec[] {
    return this.rows(server).map(toSpec)
  }

  /**
   * Makes the server's tasks match `tasks`, in order. Tasks that haven't changed keep their
   * last run. `timezone`, if given, becomes the server's.
   */
  replace(server: string, tasks: TaskSpec[], timezone?: string) {
    const { db } = this.deps
    const old = this.rows(server)
    let gone: Row[] = []
    db.transaction((tx) => {
      if (timezone !== undefined) {
        tx.update(schema.servers).set({ timezone }).where(eq(schema.servers.name, server)).run()
      }
      const left = [...old]
      for (const [position, t] of tasks.entries()) {
        const i = left.findIndex((r) => sameTask(toSpec(r), t))
        if (i >= 0) {
          const [kept] = left.splice(i, 1)
          tx.update(schema.schedules)
            .set({ position })
            .where(eq(schema.schedules.id, kept!.id))
            .run()
        } else {
          tx.insert(schema.schedules)
            .values({ server, position, ...t })
            .run()
        }
      }
      for (const r of left) tx.delete(schema.schedules).where(eq(schema.schedules.id, r.id)).run()
      gone = left
    })
    // A changed task is a new one, so an old version's countdown is called off.
    for (const r of gone) this.running.get(r.id)?.abort.abort()
    this.sync()
    this.publish(server)
  }

  /** Forgets a deleted server's tasks, calling off any countdown. */
  remove(server: string) {
    // The server row may be gone already, so this goes by the runs, not the tasks.
    for (const run of this.running.values()) if (run.server === server) run.abort.abort()
    this.deps.db.delete(schema.schedules).where(eq(schema.schedules.server, server)).run()
    this.sync()
  }

  /**
   * Runs a task now. A restart or trim still counts down its warnings first. Returns at once;
   * the result lands on the task.
   */
  runNow(server: string, id: number, userId: number): { done: Promise<void> } {
    const row = this.rows(server).find((r) => r.id === id)
    if (!row) throw new ScheduleError('No such task.')
    if (this.running.has(id)) throw new ScheduleError('That task is already running.')
    const at = this.now() + (countsDown(row.kind) ? leadMs(row.warn) : 0)
    return { done: this.run(id, at, userId, true) }
  }

  /** The kind of a server's task, or null if there's no such task. */
  kindOf(server: string, id: number): TaskView['kind'] | null {
    return this.rows(server).find((r) => r.id === id)?.kind ?? null
  }

  /**
   * Runs a task due at `at` (a restart's or trim's own time; its countdown starts before).
   * `now` is a Run now: a trim of a stopped server then starts straight away.
   */
  async run(id: number, at: number, userId: number | null, now = false): Promise<void> {
    const row = this.rows().find((r) => r.id === id)
    if (!row || this.running.has(id)) return
    const server = row.server
    const abort = new AbortController()
    this.running.set(id, { server, abort })
    this.publish(server)
    let release: (() => void) | null = null
    let outcome: Outcome
    try {
      if (row.kind === 'restart') {
        // The countdown runs without the lock, so a backup due meanwhile still happens. The
        // lock is taken only to save and restart, waiting for anything that has it then.
        outcome = (await this.deps.isRunning(server))
          ? await this.execute(row, at, abort.signal, async (signal) => {
              release = await this.claim(server, signal)
              if (!release) throw new Skipped(this.busyResult(), false)
              if (!(await this.deps.isRunning(server))) {
                throw new Skipped('Skipped: the server was stopped during the countdown', null)
              }
            })
          : { ok: null, result: "Skipped: the server wasn't running" }
      } else if (row.kind === 'trim') {
        outcome = await this.trim(row, at, abort.signal, now)
      } else {
        release = await this.claim(server, abort.signal)
        outcome = !release
          ? { ok: false, result: this.busyResult() }
          : (await this.deps.isRunning(server))
            ? await this.execute(row, at, abort.signal)
            : { ok: null, result: "Skipped: the server wasn't running" }
      }
    } catch (err) {
      outcome =
        err instanceof Skipped
          ? { ok: err.ok, result: err.message }
          : err instanceof RestartCancelled
            ? { ok: null, result: 'Cancelled before the restart' }
            : { ok: false, result: (err as Error).message || 'Something went wrong.' }
    } finally {
      ;(release as (() => void) | null)?.()
    }
    this.record(row, outcome, userId)
    this.running.delete(id)
    this.publish(server)
  }

  private busyMinutes() {
    return Math.round((this.deps.busyWaitMs ?? BUSY_WAIT_MS) / 60_000)
  }

  private busyResult() {
    return `Skipped: a backup or change was still running after ${this.busyMinutes()} minutes`
  }

  /**
   * Takes the server's lock, waiting while something else has it. Null if it never frees;
   * throws RestartCancelled if the run is called off while waiting.
   */
  private async claim(server: string, signal?: AbortSignal): Promise<(() => void) | null> {
    const deadline = this.now() + (this.deps.busyWaitMs ?? BUSY_WAIT_MS)
    const aborted = new Promise<void>((resolve) =>
      signal?.addEventListener('abort', () => resolve(), { once: true }),
    )
    for (;;) {
      if (signal?.aborted) throw new RestartCancelled('Cancelled')
      if (!this.deps.lock.isBusy(server)) {
        try {
          return this.deps.lock.lock(server)
        } catch {
          // Taken between the check and the claim; wait for it like any other.
        }
      }
      const left = deadline - this.now()
      if (left <= 0) return null
      await Promise.race([this.deps.lock.whenFree(server), this.sleep(left), aborted])
    }
  }

  /**
   * Waits until nothing holds the server's lock, without taking it. False if it never frees;
   * throws RestartCancelled if the run is called off while waiting.
   */
  private async waitFree(server: string, signal?: AbortSignal): Promise<boolean> {
    const deadline = this.now() + (this.deps.busyWaitMs ?? BUSY_WAIT_MS)
    const aborted = new Promise<void>((resolve) =>
      signal?.addEventListener('abort', () => resolve(), { once: true }),
    )
    for (;;) {
      if (signal?.aborted) throw new RestartCancelled('Cancelled')
      if (this.trimFree(server)) return true
      const left = deadline - this.now()
      if (left <= 0) return false
      const preview = this.deps.trimPreview?.(server)
      await Promise.race([
        this.deps.lock.isBusy(server) ? this.deps.lock.whenFree(server) : never,
        preview ? preview.then(noop, noop) : never,
        this.sleep(left),
        aborted,
      ])
    }
  }

  /** Whether a trim could start now: nothing holds the lock, and no preview is running. */
  private trimFree(server: string) {
    return !this.deps.lock.isBusy(server) && !this.deps.trimPreview?.(server)
  }

  /**
   * A scheduled trim: the same countdown as a restart when the server is running, then the
   * World tab's trim job (backup, stop, trim, start) with the server's saved rules. A stopped
   * server is trimmed at the time itself (or straight away for Run now), with no countdown;
   * if it's started meanwhile, the countdown runs after all. The job takes the lock, so this
   * only waits for it, and for any trim preview, to be done.
   */
  private async trim(row: Row, at: number, signal: AbortSignal, now: boolean): Promise<Outcome> {
    const trim = this.deps.trim
    if (!trim) return { ok: false, result: "This panel can't trim worlds." }
    const server = row.server
    const aborted = new Promise<void>((resolve) =>
      signal.addEventListener('abort', () => resolve(), { once: true }),
    )
    const waitFree = async (s?: AbortSignal) => {
      if (!(await this.waitFree(server, s))) {
        throw new Skipped(
          `Skipped: a backup, change or trim preview was still running after ${this.busyMinutes()} minutes`,
          false,
        )
      }
    }

    if (!(await this.deps.isRunning(server))) {
      const wait = now ? 0 : at - this.now()
      if (wait > 0) await Promise.race([this.sleep(wait), aborted])
      for (;;) {
        if (signal.aborted) throw new RestartCancelled('Cancelled')
        if (await this.deps.isRunning(server)) break
        // Nothing is awaited between seeing the server stopped and free, and the job taking
        // the lock.
        if (this.trimFree(server)) return { ok: true, result: await trim(server) }
        await waitFree(signal)
      }
      // Started while the trim waited: players on it are warned like anyone else.
      at = Math.max(at, this.now() + leadMs(row.warn))
    }

    let summary = ''
    await runRestart(
      {
        rcon: (command) => this.deps.rcon(server, command),
        restart: async () => {
          await waitFree(signal)
          // As above: the job takes the lock before anything else can.
          summary = await trim(server)
        },
        now: this.now,
        sleep: this.sleep,
        colour: this.deps.colour?.(),
        beforeRestart: waitFree,
        reason: 'for world maintenance',
      },
      { warn: row.warn, skipWhenEmpty: row.skipWhenEmpty },
      at,
      signal,
    )
    return { ok: true, result: summary }
  }

  /**
   * Calls off a restart's or trim's countdown. Commands and announcements are over too fast to
   * stop, and a trim that has started its job finishes.
   */
  cancel(server: string, id: number) {
    const row = this.rows(server).find((r) => r.id === id)
    if (!row) throw new ScheduleError('No such task.')
    const run = this.running.get(id)
    if (!run) throw new ScheduleError("That task isn't running.")
    run.abort.abort()
  }

  private async execute(
    row: Row,
    at: number,
    signal: AbortSignal,
    beforeRestart?: (signal?: AbortSignal) => Promise<void>,
  ): Promise<Outcome> {
    const rcon = (command: string) => this.deps.rcon(row.server, command)
    const colour = this.deps.colour?.()
    if (row.kind === 'command') {
      const reply = await rcon(row.text ?? '')
      return { ok: true, result: 'Ran', reply: reply.slice(0, MAX_REPLY) }
    }
    if (row.kind === 'announce') {
      await rcon(tellAll(row.text ?? '', colour))
      return { ok: true, result: 'Announced' }
    }
    const out = await runRestart(
      {
        rcon,
        restart: () => this.deps.restart(row.server),
        now: this.now,
        sleep: this.sleep,
        colour,
        beforeRestart,
      },
      { warn: row.warn, skipWhenEmpty: row.skipWhenEmpty },
      at,
      signal,
    )
    const how = out.empty
      ? 'nobody was online, so no countdown'
      : `${out.warned} warning${out.warned === 1 ? '' : 's'}`
    return { ok: true, result: `Restarted in ${out.tookSeconds}s (${how})` }
  }

  private record(row: Row, o: Outcome, userId: number | null) {
    const { db } = this.deps
    db.update(schema.schedules)
      .set({
        lastRunAt: new Date(this.now()),
        lastOk: o.ok,
        lastResult: o.result,
        lastReply: o.reply ?? null,
      })
      .where(eq(schema.schedules.id, row.id))
      .run()
    db.insert(schema.audit)
      .values({
        userId,
        action: 'schedule.run',
        target: row.server,
        detail: { task: describeTask(toSpec(row)), result: o.result, ok: o.ok },
      })
      .run()
    const kind = 'schedule.failed' as const
    if (o.ok === false) {
      this.deps.notify?.notify({
        kind,
        server: row.server,
        title: `Scheduled ${KIND_NAMES[row.kind]} failed`,
        detail: `${describeTask(toSpec(row))}: ${o.result}`,
        severity: 'warning',
        link: `/servers/${row.server}/settings#schedules`,
      })
    } else if (o.ok === true) {
      this.deps.notify?.resolve({
        kind,
        server: row.server,
        title: 'Scheduled tasks are working again',
        severity: 'ok',
        link: `/servers/${row.server}/settings#schedules`,
      })
    }
  }

  private publish(server: string) {
    this.deps.bus?.publish(`schedules:${server}`, this.view(server))
  }
}

const never = new Promise<void>(() => {})
const noop = () => {}

const KIND_NAMES: Record<Row['kind'], string> = {
  restart: 'restart',
  command: 'command',
  announce: 'announcement',
  trim: 'trim',
}

function toSpec(r: Row): TaskSpec {
  return { kind: r.kind, cron: r.cron, text: r.text, warn: r.warn, skipWhenEmpty: r.skipWhenEmpty }
}

/** How early a restart or trim starts: its longest warning. */
function leadMs(warn: number[]) {
  return Math.max(0, ...warn) * 1000
}
