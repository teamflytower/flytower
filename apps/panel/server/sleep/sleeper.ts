/**
 * Sleep when empty (#385). A server with sleep on stops once nobody has been on it for its
 * set time, and starts again when a player tries to join.
 *
 * Nothing is polled. The log watcher's join, leave, "Done" and "Stopping" lines (inotify) say
 * when a server empties; a timer runs out the wait; the hostname router says when someone
 * tries to join a sleeping server (`wakes.follow`); systemd's state changes say when it's up
 * again, however it was started.
 */
import type { ServiceState } from '../jobs/status'
import type { LogEvent } from '../notify/watchers'

export interface SleepServer {
  name: string
  /** Minutes with nobody on before it sleeps; null when sleep is off. */
  sleepAfter: number | null
  /** When it was put to sleep, or null. */
  asleepSince: Date | null
}

export interface SleeperDeps {
  /** Every server's sleep setting and state, from the database. */
  servers: () => SleepServer[]
  /** Whether a player trying to join can reach the router for this server, to wake it. */
  wakeable: (name: string) => boolean
  /** systemd's state for a server. */
  status: (name: string) => Promise<ServiceState | undefined>
  /** How many players are on, or null if it can't be told (the console didn't answer). */
  players: (name: string) => Promise<number | null>
  stop: (name: string) => Promise<void>
  start: (name: string) => Promise<void>
  /** Saves when the server went to sleep, or null when it's awake. */
  setAsleep: (name: string, since: Date | null) => void
  /** Something about which servers are asleep changed: tell the router and the panel. */
  changed: () => void
  /** Records what happened, for the audit log. */
  audit: (name: string, action: 'server.slept' | 'server.woke', detail?: object) => void
  log?: (message: string) => void
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (t: unknown) => void
}

const RUNNING = new Set<ServiceState>(['active', 'activating'])

export class Sleeper {
  private timers = new Map<string, { timer: unknown; at: number }>()
  /** Asleep servers seen stopped since, so a start from then on means they're awake. */
  private down = new Set<string>()
  private waking = new Set<string>()
  private readonly now: () => number
  private readonly setTimer: (fn: () => void, ms: number) => unknown
  private readonly clearTimer: (t: unknown) => void

  constructor(private deps: SleeperDeps) {
    this.now = deps.now ?? Date.now
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>))
  }

  private server(name: string): SleepServer | undefined {
    return this.deps.servers().find((s) => s.name === name)
  }

  /** The servers asleep now. */
  asleep(): string[] {
    return this.deps
      .servers()
      .filter((s) => s.asleepSince)
      .map((s) => s.name)
  }

  /** When each server with a countdown running will sleep. */
  countdowns(): Record<string, number> {
    return Object.fromEntries([...this.timers].map(([name, t]) => [name, t.at]))
  }

  /** A line from a server's log. */
  observe(name: string, e: LogEvent) {
    switch (e.kind) {
      case 'joined':
      case 'stopping':
        this.cancel(name)
        break
      case 'ready':
      case 'left':
        // After the roster has taken the line in, whichever heard it first.
        queueMicrotask(() => void this.check(name))
        break
    }
  }

  /** systemd's states, whenever any changes. */
  statuses(states: Record<string, ServiceState>) {
    let woke = false
    for (const s of this.deps.servers()) {
      if (!s.asleepSince) {
        this.down.delete(s.name)
        continue
      }
      const state = states[s.name]
      if (state === 'inactive' || state === 'failed') this.down.add(s.name)
      else if (state && RUNNING.has(state) && this.down.has(s.name)) {
        // Started again, by a join or by hand: it's awake.
        this.down.delete(s.name)
        this.deps.setAsleep(s.name, null)
        woke = true
      }
    }
    if (woke) this.deps.changed()
  }

  /**
   * Looks at every server once, as the panel starts: an empty one starts counting down, and
   * one asleep that has been started since isn't asleep any more.
   */
  async boot() {
    const states: Record<string, ServiceState> = {}
    for (const s of this.deps.servers()) {
      const state = await this.deps.status(s.name).catch(() => undefined)
      if (state) states[s.name] = state
      // Asleep and up: it was started while the panel was away.
      if (s.asleepSince && state && !RUNNING.has(state)) this.down.add(s.name)
      if (s.asleepSince && state && RUNNING.has(state)) {
        this.deps.setAsleep(s.name, null)
        this.deps.changed()
      }
    }
    for (const s of this.deps.servers()) {
      if (s.sleepAfter && states[s.name] === 'active') await this.check(s.name)
    }
  }

  /** The setting or address changed: start or stop counting down. */
  changed(name: string) {
    const s = this.server(name)
    if (!s?.sleepAfter || !this.deps.wakeable(name)) {
      this.cancel(name)
      // Turned off, or its address went, while asleep: nothing can wake it, so it's stopped.
      if (s?.asleepSince) {
        this.deps.setAsleep(name, null)
        this.down.delete(name)
      }
      this.deps.changed()
      return
    }
    void this.check(name)
  }

  /**
   * Hostname routing was turned on or off. Without it, nobody can wake a server, so those
   * asleep are just stopped and none counts down.
   */
  recheck() {
    let changed = false
    for (const s of this.deps.servers()) {
      if (s.asleepSince && !this.deps.wakeable(s.name)) {
        this.deps.setAsleep(s.name, null)
        this.down.delete(s.name)
        changed = true
      }
      void this.check(s.name)
    }
    if (changed) this.deps.changed()
  }

  forget(name: string) {
    this.cancel(name)
    this.down.delete(name)
    this.waking.delete(name)
  }

  /** Counts down if the server is up, empty and could be woken; otherwise stops counting. */
  async check(name: string) {
    const s = this.server(name)
    if (!s?.sleepAfter || !this.deps.wakeable(name)) return this.cancel(name)
    if ((await this.deps.status(name).catch(() => undefined)) !== 'active') {
      return this.cancel(name)
    }
    const players = await this.deps.players(name)
    if (players !== 0) return this.cancel(name)
    if (this.timers.has(name)) return
    const ms = s.sleepAfter * 60_000
    const timer = this.setTimer(() => void this.fire(name), ms)
    this.timers.set(name, { timer, at: this.now() + ms })
  }

  private cancel(name: string) {
    const t = this.timers.get(name)
    if (!t) return
    this.clearTimer(t.timer)
    this.timers.delete(name)
  }

  /** The wait is over. If it's still empty, it goes to sleep. */
  private async fire(name: string) {
    this.timers.delete(name)
    const s = this.server(name)
    if (!s?.sleepAfter || s.asleepSince || !this.deps.wakeable(name)) return
    if ((await this.deps.status(name).catch(() => undefined)) !== 'active') return
    if ((await this.deps.players(name)) !== 0) return
    // Marked first, so the router answers "sleeping" (not "stopped") as soon as it's down.
    this.deps.setAsleep(name, new Date(this.now()))
    this.down.delete(name)
    this.deps.changed()
    try {
      await this.deps.stop(name)
      this.deps.audit(name, 'server.slept', { after: s.sleepAfter })
    } catch (err) {
      this.deps.log?.(`[flytower] ${name} couldn't go to sleep: ${(err as Error).message}`)
      this.deps.setAsleep(name, null)
      this.deps.changed()
    }
  }

  /** A player tried to join. Starts the server if it's asleep. */
  async wake(name: string) {
    const s = this.server(name)
    if (!s?.asleepSince || this.waking.has(name)) return
    const state = await this.deps.status(name).catch(() => undefined)
    if (state && RUNNING.has(state)) return
    this.waking.add(name)
    try {
      await this.deps.start(name)
      this.deps.audit(name, 'server.woke')
    } catch (err) {
      this.deps.log?.(`[flytower] waking ${name} failed: ${(err as Error).message}`)
    } finally {
      this.waking.delete(name)
    }
  }

  close() {
    for (const name of [...this.timers.keys()]) this.cancel(name)
  }
}
