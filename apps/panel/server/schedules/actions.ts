/**
 * What a scheduled task can do: restart, run a console command, announce. Each is an action
 * in a registry, so the schedule service runs whichever a task names without knowing it.
 */
import type { TaskSpec } from '../../shared/schedules'
import { Registry } from '../registry'
import { runRestart, tellAll } from './restart'

/** What one run came to. `ok` is null when it was skipped. */
export interface Outcome {
  ok: boolean | null
  result: string
  reply?: string | null
}

/** What an action can use while it runs. */
export interface ActionContext {
  server: string
  rcon: (command: string) => Promise<string>
  /** The panel's normal restart; resolves once the server is running again. */
  restart: () => Promise<void>
  now: () => number
  sleep: (ms: number) => Promise<void>
  /** The colour for in-game messages. */
  colour?: string
  /** For actions that take the server's lock themselves: call it just before the change. */
  beforeChange?: (signal?: AbortSignal) => Promise<void>
}

export interface ScheduleAction {
  /** Matches a TASK_KINDS entry and the `kind` stored on each task. */
  readonly id: TaskSpec['kind']
  /** How a person would name it, like "announcement", for "Scheduled announcement failed". */
  readonly noun: string
  /**
   * True when the action takes the server's lock only at the moment it changes something
   * (through `beforeChange`), so a long lead-up doesn't hold up backups. Otherwise the lock is
   * held for the whole run.
   */
  readonly lateLock?: boolean
  /** How long before the task's time the run starts, like a restart's warnings. */
  leadMs?(task: TaskSpec): number
  run(ctx: ActionContext, task: TaskSpec, at: number, signal: AbortSignal): Promise<Outcome>
}

export const MAX_REPLY = 4000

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
  lateLock: true,
  /** Its longest warning. */
  leadMs: (task) => Math.max(0, ...task.warn) * 1000,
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

export const scheduleActions = new Registry<ScheduleAction>('scheduled task action')
for (const action of [restartAction, commandAction, announceAction])
  scheduleActions.register(action)
