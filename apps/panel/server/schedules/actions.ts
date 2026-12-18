/**
 * What a scheduled task can do: restart, run a console command, announce, trim unused
 * chunks. Each is an action in a registry, so the schedule service runs whichever a task
 * names without knowing it.
 */
import type { TaskSpec } from '../../shared/schedules'
import { Registry } from '../registry'
import { RestartCancelled, runRestart, tellAll } from './restart'

/** What one run came to. `ok` is null when it was skipped. */
export interface Outcome {
  ok: boolean | null
  result: string
  reply?: string | null
}

/** A run that didn't happen, and whether that counts as a failure (`ok` false) or not (null). */
export class Skipped extends Error {
  constructor(
    message: string,
    public ok: false | null,
  ) {
    super(message)
  }
}

/** What an action can use while it runs. */
export interface ActionContext {
  server: string
  rcon: (command: string) => Promise<string>
  /** The panel's normal restart; resolves once the server is running again. */
  restart: () => Promise<void>
  isRunning: () => Promise<boolean>
  now: () => number
  sleep: (ms: number) => Promise<void>
  /** The colour for in-game messages. */
  colour?: string
  /** Someone pressed Run now, rather than the schedule firing. */
  runNow: boolean
  /** For `late` actions: takes the server's lock just before the change. */
  beforeChange?: (signal?: AbortSignal) => Promise<void>
  /** For `self` actions: whether nothing holds the server's lock and no trim preview runs. */
  isFree: () => boolean
  /** For `self` actions: waits for that, throwing Skipped if it takes too long. */
  waitFree: (signal?: AbortSignal) => Promise<void>
  /** The World tab's trim job with the server's saved rules, if this panel can trim. */
  trim?: () => Promise<string>
}

export interface ScheduleAction {
  /** Matches a TASK_KINDS entry and the `kind` stored on each task. */
  readonly id: TaskSpec['kind']
  /** How a person would name it, like "announcement", for "Scheduled announcement failed". */
  readonly noun: string
  /**
   * How the server's lock is taken:
   * - `hold` (the default): for the whole run, which only happens while the server runs.
   * - `late`: only through `beforeChange`, just before the change, so a long countdown doesn't
   *   hold up backups. Skipped if the server isn't running.
   * - `self`: the action waits for the lock to be free itself (`isFree`, `waitFree`) and
   *   decides what to do with a stopped server.
   */
  readonly lock?: 'hold' | 'late' | 'self'
  /** How long before the task's time the run starts, like a restart's warnings. */
  leadMs?(task: TaskSpec): number
  run(ctx: ActionContext, task: TaskSpec, at: number, signal: AbortSignal): Promise<Outcome>
}

export const MAX_REPLY = 4000

/** The longest warning, for actions that count down. */
const longestWarning = (task: TaskSpec) => Math.max(0, ...task.warn) * 1000

export const commandAction: ScheduleAction = {
  id: 'command',
  noun: 'command',
  async run(ctx, task) {
    const reply = await ctx.rcon(task.text ?? '')
    return { ok: true, result: 'Ran', reply: reply.slice(0, MAX_REPLY) }
  },
}

export const announceAction: ScheduleAction = {
  id: 'announce',
  noun: 'announcement',
  async run(ctx, task) {
    await ctx.rcon(tellAll(task.text ?? '', ctx.colour))
    return { ok: true, result: 'Announced' }
  },
}

export const restartAction: ScheduleAction = {
  id: 'restart',
  noun: 'restart',
  lock: 'late',
  leadMs: longestWarning,
  async run(ctx, task, at, signal) {
    const out = await runRestart(
      {
        rcon: ctx.rcon,
        restart: ctx.restart,
        now: ctx.now,
        sleep: ctx.sleep,
        colour: ctx.colour,
        beforeRestart: ctx.beforeChange,
      },
      { warn: task.warn, skipWhenEmpty: task.skipWhenEmpty },
      at,
      signal,
    )
    const how = out.empty
      ? 'nobody was online, so no countdown'
      : `${out.warned} warning${out.warned === 1 ? '' : 's'}`
    return { ok: true, result: `Restarted in ${out.tookSeconds}s (${how})` }
  },
}

/**
 * A scheduled trim: the same countdown as a restart when the server is running, then the
 * World tab's trim job (backup, stop, trim, start) with the server's saved rules. A stopped
 * server is trimmed at the time itself (or straight away for Run now), with no countdown; if
 * it's started meanwhile, the countdown runs after all. The job takes the lock, so this only
 * waits for it, and for any trim preview, to be done.
 */
export const trimAction: ScheduleAction = {
  id: 'trim',
  noun: 'trim',
  lock: 'self',
  leadMs: longestWarning,
  async run(ctx, task, at, signal) {
    const trim = ctx.trim
    if (!trim) return { ok: false, result: "This panel can't trim worlds." }
    const aborted = new Promise<void>((resolve) =>
      signal.addEventListener('abort', () => resolve(), { once: true }),
    )

    if (!(await ctx.isRunning())) {
      const wait = ctx.runNow ? 0 : at - ctx.now()
      if (wait > 0) await Promise.race([ctx.sleep(wait), aborted])
      for (;;) {
        if (signal.aborted) throw new RestartCancelled('Cancelled')
        if (await ctx.isRunning()) break
        // Nothing is awaited between seeing the server stopped and free, and the job taking
        // the lock.
        if (ctx.isFree()) return { ok: true, result: await trim() }
        await ctx.waitFree(signal)
      }
      // Started while the trim waited: players on it are warned like anyone else.
      at = Math.max(at, ctx.now() + longestWarning(task))
    }

    let summary = ''
    await runRestart(
      {
        rcon: ctx.rcon,
        restart: async () => {
          await ctx.waitFree(signal)
          // As above: the job takes the lock before anything else can.
          summary = await trim()
        },
        now: ctx.now,
        sleep: ctx.sleep,
        colour: ctx.colour,
        beforeRestart: ctx.waitFree,
        reason: 'for world maintenance',
      },
      { warn: task.warn, skipWhenEmpty: task.skipWhenEmpty },
      at,
      signal,
    )
    return { ok: true, result: summary }
  },
}

export const scheduleActions = new Registry<ScheduleAction>('scheduled task action')
for (const action of [restartAction, commandAction, announceAction, trimAction]) {
  scheduleActions.register(action)
}
