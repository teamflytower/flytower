/**
 * Servers waiting to switch to a newer Java. Updating Java installs the new build beside the
 * old one and points each server on that major at it; a running server keeps its old build
 * until it next starts, however it's started (the panel, a schedule, Discord, a crash
 * restart). The status watcher already hears every start and stop from systemd, so when a
 * waiting server changes state this asks the agent which build each server runs, records the
 * switch in that server's Activity, and lets the agent remove builds nothing uses any more.
 * Nothing is polled.
 */
import type { Result } from '@flytower/protocol'
import { schema, type Db } from './db'
import { compareJava } from './java-updates'
import { getSetting, setSetting } from './settings'

type Status = Result<'service.status'>

export interface PendingSwitch {
  major: number
  /** The build it was on when Java was updated. */
  from: string
  /** The build it switches to. */
  to: string
}

export type PendingSwitches = Record<string, PendingSwitch>

export interface JavaSwitchDeps {
  db: Db
  /** `runtime.prune` through the agent. */
  prune: () => Promise<Result<'runtime.prune'>>
  /** The servers that still exist. */
  servers: () => string[]
  /** Something waiting changed, so the System page can update. */
  changed?: () => void
  /**
   * A server counts as started as soon as systemd forks it, a moment before Java is running,
   * so a started server not yet seen on any build is looked at again after this long.
   */
  retryMs?: number
  /** How many times to look again. */
  retries?: number
}

export class JavaSwitches {
  /** Each server's last state and start time, to tell starts and stops apart from repeats. */
  private seen = new Map<string, string>()
  private queue: Promise<void> = Promise.resolve()
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private retriesLeft: number
  private first = true

  constructor(private d: JavaSwitchDeps) {
    this.retriesLeft = d.retries ?? 3
  }

  pending(): PendingSwitches {
    return getSetting(this.d.db, 'java.pending') ?? {}
  }

  /** Servers on `major` that haven't started on its newest build yet. */
  waiting(major: number): string[] {
    return Object.entries(this.pending())
      .filter(([, p]) => p.major === major)
      .map(([name]) => name)
      .sort()
  }

  /** After an update: these servers switch from `from` to `to` at their next start. */
  expect(servers: string[], major: number, from: string, to: string) {
    if (!servers.length) return
    const pending = this.pending()
    for (const s of servers) {
      // A server that missed an earlier update still started on the earlier build.
      pending[s] = { major, from: pending[s]?.major === major ? pending[s].from : from, to }
    }
    this.save(pending)
  }

  /** From the status watcher: whatever changed. */
  observe(statuses: Record<string, Status | null>) {
    const pending = this.pending()
    let act = this.first && Object.keys(pending).length > 0
    this.first = false
    for (const [server, s] of Object.entries(statuses)) {
      if (!s || s.active === 'unknown') continue
      const key = `${s.active}|${s.since ?? ''}`
      if (this.seen.get(server) === key) continue
      this.seen.set(server, key)
      if (
        server in pending &&
        (s.active === 'active' || s.active === 'inactive' || s.active === 'failed')
      ) {
        act = true
      }
    }
    if (act) {
      this.retriesLeft = this.d.retries ?? 3
      void this.reconcile()
    }
  }

  /** Asks the agent which build each server runs, and records the switches. One at a time. */
  reconcile(): Promise<void> {
    this.queue = this.queue
      .then(() => this.reconcileNow())
      .catch((err) => console.error('[flytower] checking Java switches failed', err))
    return this.queue
  }

  private async reconcileNow() {
    const { running } = await this.d.prune()
    const pending = this.pending()
    const exists = new Set(this.d.servers())
    let changed = false
    let startedButUnseen = false
    for (const [server, p] of Object.entries(pending)) {
      if (!exists.has(server)) {
        delete pending[server]
        changed = true
        continue
      }
      const on = running[server]
      if (!on) {
        if (this.seen.get(server)?.startsWith('active|')) startedButUnseen = true
        continue
      }
      if (on.major !== p.major) {
        // It was moved to another Java (a new Minecraft version, say): nothing to switch to.
        delete pending[server]
        changed = true
        continue
      }
      if (compareJava(on.version, p.from) <= 0) continue
      this.d.db
        .insert(schema.audit)
        .values({
          userId: null,
          action: 'server.java_switched',
          target: server,
          detail: { major: p.major, from: p.from, to: on.version },
        })
        .run()
      delete pending[server]
      changed = true
    }
    if (changed) this.save(pending)
    if (startedButUnseen && this.retriesLeft > 0 && !this.retryTimer) {
      this.retriesLeft--
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null
        void this.reconcile()
      }, this.d.retryMs ?? 5000)
    }
  }

  private save(pending: PendingSwitches) {
    setSetting(this.d.db, 'java.pending', pending)
    this.d.changed?.()
  }

  stop() {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
  }
}
