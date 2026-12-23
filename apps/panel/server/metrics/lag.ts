/**
 * Lag alerts (#422), from what flytower-probe reports: no polling. A server is lagging when the
 * slowest 1 in 20 ticks over the last minute stay over its threshold for half a minute; it's
 * smooth again once they've been under it for a minute. A freeze is a single tick over the
 * spike threshold. Each alert says what most likely caused it: garbage collection, one world,
 * or something outside the worlds' own ticks (a save, players connecting, a mod).
 */
import type { SubEvent } from '@flytower/protocol'
import type { Notifier } from '../notify/types'
import type { LagAlerts } from '../../shared/lag-alerts'

type Summary = Extract<SubEvent<'probe.follow'>, { type: 'summary' }>
type Spike = Extract<SubEvent<'probe.follow'>, { type: 'spike' }>

/** Summaries over the threshold in a row before it counts as lagging (one every 10 s). */
export const LAG_AFTER = 3
/** Summaries under it in a row before it's smooth again. */
export const SMOOTH_AFTER = 6
/** Start-up is slow everywhere: lag isn't judged until the server has been up this long. */
export const WARM_UP_S = 120
/** Freezes on one server are told about at most this often. */
export const FREEZE_QUIET_MS = 30 * 60_000
/** A freeze counts only while the probe's latest summary is this recent (so not at start-up). */
const SUMMARY_FRESH_MS = 30_000

export interface LagDeps {
  notify: Notifier
  /** The server's lag settings, or null if it has none (gone, say). */
  settings: (server: string) => LagAlerts | null
  /** Records what Flytower noticed in the activity log. */
  audit: (action: 'server.lagging' | 'server.lag_spike', server: string, detail: object) => void
  now?: () => number
}

interface State {
  summaryAt: number
  uptime: number
  over: number
  under: number
  lagging: boolean
  frozeAt: number
}

/** "the Nether" for minecraft:the_nether; other worlds by their own name. */
export function worldName(id: string): string {
  const named: Record<string, string> = {
    'minecraft:overworld': 'the Overworld',
    'minecraft:the_nether': 'the Nether',
    'minecraft:the_end': 'the End',
  }
  return named[id] ?? id
}

/** "850 ms", "1.4 s". */
export function duration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`
}

/** Why a single tick was slow, as far as the probe can tell. */
export function freezeCause(spike: Spike): string {
  if (spike.gcMs >= spike.ms / 2)
    return `Garbage collection paused the game for ${duration(spike.gcMs)}.`
  if (spike.world === undefined) return 'The cause is unknown.'
  const worldMs = spike.worldMs ?? 0
  if (worldMs >= spike.ms / 2)
    return `Most of it was ${worldName(spike.world)} (${duration(worldMs)}).`
  return 'Most of it was outside the worlds: often a save, players joining or a mod.'
}

/** Why the last minute was slow, as far as the probe can tell. */
export function lagCause(summary: Summary): string {
  const ten = summary.windows['10s']
  const busyMs = ten.mean * ten.ticks
  if (busyMs > 0 && summary.gc.pauseMs >= busyMs * 0.3) {
    const pct = Math.round((summary.heap.usedMb / Math.max(1, summary.heap.maxMb)) * 100)
    return `Garbage collection is taking much of the time, with the heap ${pct}% full.`
  }
  const slowest = [...summary.worlds].sort((a, b) => b['1m'].p95 - a['1m'].p95)[0]
  if (!slowest || slowest['1m'].p95 <= 0) return ''
  if (slowest['1m'].p95 < summary.windows['1m'].p95 / 2) {
    return 'Most of it is outside the worlds: often saves, players or a mod.'
  }
  return `The slowest world is ${worldName(slowest.name)}.`
}

export class LagWatcher {
  private states = new Map<string, State>()
  private now: () => number

  constructor(private deps: LagDeps) {
    this.now = deps.now ?? Date.now
  }

  /** Takes one report from a server's probe. */
  take(server: string, event: SubEvent<'probe.follow'>) {
    const settings = this.deps.settings(server)
    if (!settings?.on) {
      if (this.states.has(server)) this.clear(server)
      return
    }
    if (event.type === 'summary') this.summary(server, event, settings)
    else this.spike(server, event, settings)
  }

  /**
   * Forgets a server, closing any open bout with an all-clear that says why: its alerts or its
   * probe were turned off, say.
   */
  clear(server: string, why = 'Lag alerts were turned off.') {
    this.states.delete(server)
    this.smooth(server, null, why)
  }

  private state(server: string): State {
    let s = this.states.get(server)
    if (!s) {
      s = { summaryAt: 0, uptime: 0, over: 0, under: 0, lagging: false, frozeAt: -Infinity }
      this.states.set(server, s)
    }
    return s
  }

  private summary(server: string, summary: Summary, settings: LagAlerts) {
    const s = this.state(server)
    const restarted = summary.uptime < s.uptime
    s.summaryAt = this.now()
    s.uptime = summary.uptime
    if (restarted) {
      s.over = 0
      s.under = 0
    }
    const minute = summary.windows['1m']
    if (summary.uptime < WARM_UP_S || minute.ticks === 0) return
    if (minute.p95 > settings.tickMs) {
      s.over++
      s.under = 0
      if (!s.lagging && s.over >= LAG_AFTER) {
        s.lagging = true
        this.lagging(server, summary, settings)
      }
    } else {
      s.under++
      s.over = 0
      // Once per smooth run, whatever this process remembers: a bout can still be open from
      // before the panel restarted. The notifier sends nothing if none is.
      if (s.under === SMOOTH_AFTER) {
        s.lagging = false
        this.smooth(server, settings)
      }
    }
  }

  private spike(server: string, spike: Spike, settings: LagAlerts) {
    if (spike.ms < settings.spikeMs) return
    const s = this.state(server)
    const now = this.now()
    const uptime = s.uptime + (now - s.summaryAt) / 1000
    if (now - s.summaryAt > SUMMARY_FRESH_MS || uptime < WARM_UP_S) return
    if (now - s.frozeAt < FREEZE_QUIET_MS) return
    s.frozeAt = now
    const cause = freezeCause(spike)
    this.deps.audit('server.lag_spike', server, {
      ms: spike.ms,
      gcMs: spike.gcMs,
      ...(spike.world !== undefined && { world: spike.world, worldMs: spike.worldMs }),
    })
    this.deps.notify.notify({
      kind: 'server.lag_spike',
      server,
      title: `Server froze for ${duration(spike.ms)}`,
      detail: `One tick took ${duration(spike.ms)}. ${cause}`,
      severity: 'warning',
      link: link(server),
    })
  }

  private lagging(server: string, summary: Summary, settings: LagAlerts) {
    const minute = summary.windows['1m']
    const cause = lagCause(summary)
    this.deps.audit('server.lagging', server, {
      p95: minute.p95,
      tps: minute.tps,
      tickMs: settings.tickMs,
    })
    this.deps.notify.notify({
      kind: 'server.lagging',
      server,
      title: 'Server is lagging',
      detail:
        `1 in 20 ticks took over ${duration(minute.p95)} in the last minute, at ${minute.tps} TPS.` +
        (cause ? ` ${cause}` : ''),
      severity: 'warning',
      link: link(server),
    })
  }

  private smooth(server: string, settings: LagAlerts | null, why = '') {
    this.deps.notify.resolve({
      kind: 'server.lagging',
      server,
      title: 'Server is running smoothly again',
      detail: settings
        ? `1 in 20 ticks now take under ${settings.tickMs} ms.`
        : why,
      severity: 'ok',
      link: link(server),
    })
  }
}

/** The server's performance charts. */
const link = (server: string) => `/?metrics=${encodeURIComponent(server)}`
