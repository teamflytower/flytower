/**
 * What each server's flytower-probe says (#421), kept in memory: its latest summary and its
 * recent slow ticks. One `probe.follow` subscription per server covers every start, since the
 * probe connects to the agent whenever the server starts. The minute sampler reads tick times
 * from here, and asks the console (`tick query`) only when there's no fresh summary.
 */
import type { SubEvent as ProtocolEvent } from '@flytower/protocol'

export type ProbeSummary = Extract<ProtocolEvent<'probe.follow'>, { type: 'summary' }>
export type ProbeSpike = Extract<ProtocolEvent<'probe.follow'>, { type: 'spike' }>
export type ProbeProfile = Extract<
  ProtocolEvent<'probe.follow'>,
  { type: 'profile' | 'profileLive' }
>
/** What the probe reports, less the profiler's events, which go to `onProfile` first. */
export type ProbeReport = Exclude<ProtocolEvent<'probe.follow'>, ProbeProfile>
type SubEvent<V extends 'probe.follow'> = V extends 'probe.follow' ? ProbeReport : never

/** How long a summary counts as current: the probe sends one every ten seconds. */
export const FRESH_MS = 30_000
const KEEP_SPIKES = 50

/** Opens a server's subscription; null when the agent doesn't offer it. */
export type OpenProbe = (
  server: string,
  handlers: {
    onEvent: (event: ProtocolEvent<'probe.follow'>) => void
    onEnd: () => void
  },
) => Promise<{ close(): void } | null>

export interface ProbeState {
  /** The latest summary and when it came. */
  summary: { at: number; report: ProbeSummary } | null
  /** Slow ticks, newest last, with when they ended. */
  spikes: { at: number; ms: number; gcMs: number; world?: string; worldMs?: number }[]
  /** Garbage collection pauses since the minute sampler last took them. */
  gc: { pauses: number; ms: number }
}

export class ProbeWatcher {
  private profileListeners = new Set<(server: string, event: ProbeProfile) => void>()
  private updateListeners = new Set<(server: string) => void>()
  private subs = new Map<string, Promise<{ close(): void } | null>>()
  private states = new Map<string, ProbeState>()
  private listeners = new Set<(server: string) => void>()
  private reportListeners = new Set<(server: string, event: SubEvent<'probe.follow'>) => void>()

  constructor(
    private open: OpenProbe,
    private now: () => number = Date.now,
  ) {}

  /** Follows exactly these servers: starts on new ones, stops on the rest. */
  watch(servers: string[]) {
    const wanted = new Set(servers)
    for (const [server, sub] of this.subs) {
      if (wanted.has(server)) continue
      this.subs.delete(server)
      this.states.delete(server)
      void sub.then((s) => s?.close())
    }
    for (const server of wanted) {
      if (this.subs.has(server)) continue
      // A stream's end only forgets that stream, not a newer one. (It ends asynchronously,
      // so `sub` is set by then.)
      const sub: Promise<{ close(): void } | null> = this.open(server, {
        onEvent: (event) => this.heard(server, event),
        // Ended for good (the server went, say): try again on the next watch.
        onEnd: () => {
          if (this.subs.get(server) === sub) this.subs.delete(server)
        },
      }).catch(() => null)
      this.subs.set(server, sub)
      // No subscription to be had: forget it, so a later watch can try again.
      void sub.then((s) => {
        if (!s && this.subs.get(server) === sub) this.subs.delete(server)
      })
    }
  }

  stop() {
    this.watch([])
  }

  /** Calls `fn` with a server's name after each summary or slow tick its probe sends. */
  onUpdate(fn: (server: string) => void): () => void {
    this.updateListeners.add(fn)
    return () => this.updateListeners.delete(fn)
  }

  /** Calls `fn` with each step of a profile the server's probe records (#423), and its live view. */
  onProfile(fn: (server: string, event: ProbeProfile) => void): () => void {
    this.profileListeners.add(fn)
    return () => this.profileListeners.delete(fn)
  }

  /** Sends the profiler's events on, and keeps the rest. */
  private heard(server: string, event: ProtocolEvent<'probe.follow'>) {
    if (event.type === 'profile' || event.type === 'profileLive') {
      for (const fn of this.profileListeners) fn(server, event)
      return
    }
    this.take(server, event)
    for (const fn of this.updateListeners) fn(server)
  }

  /**
   * Calls `fn` with a server's name when its probe starts reporting after a gap, or its hooks
   * change: what the routing service needs to know to send PROXY headers. Returns the undo.
   */
  onChange(fn: (server: string) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  /** Calls `fn` with each report as it comes, for lag alerts. Returns the undo. */
  onReport(fn: (server: string, event: SubEvent<'probe.follow'>) => void): () => void {
    this.reportListeners.add(fn)
    return () => this.reportListeners.delete(fn)
  }

  private take(server: string, event: SubEvent<'probe.follow'>) {
    const state = this.states.get(server) ?? { summary: null, spikes: [], gc: { pauses: 0, ms: 0 } }
    const now = this.now()
    if (event.type === 'summary') {
      const before = this.fresh(server)
      state.summary = { at: now, report: event }
      state.gc = {
        pauses: state.gc.pauses + event.gc.pauses,
        ms: state.gc.ms + event.gc.pauseMs,
      }
      this.states.set(server, state)
      const same =
        before &&
        JSON.stringify(before.hooks) === JSON.stringify(event.hooks) &&
        before.uptime <= event.uptime
      if (!same) for (const fn of this.listeners) fn(server)
    } else {
      state.spikes.push({
        at: now - event.ago,
        ms: event.ms,
        gcMs: event.gcMs,
        ...(event.world !== undefined && { world: event.world, worldMs: event.worldMs ?? 0 }),
      })
      if (state.spikes.length > KEEP_SPIKES)
        state.spikes.splice(0, state.spikes.length - KEEP_SPIKES)
    }
    this.states.set(server, state)
    for (const fn of this.reportListeners) {
      try {
        fn(server, event)
      } catch (err) {
        console.error('[flytower] probe report listener failed', err)
      }
    }
  }

  /** The pauses since the last call, and starts counting afresh. */
  takeGc(server: string): { pauses: number; ms: number } {
    const state = this.states.get(server)
    if (!state) return { pauses: 0, ms: 0 }
    const gc = state.gc
    state.gc = { pauses: 0, ms: 0 }
    return gc
  }

  /** What the server's probe said lately, or null if it hasn't. */
  state(server: string): ProbeState | null {
    return this.states.get(server) ?? null
  }

  /** The server's latest summary if it's current, so the probe is running now. */
  fresh(server: string): ProbeSummary | null {
    const s = this.states.get(server)?.summary
    return s && this.now() - s.at <= FRESH_MS ? s.report : null
  }
}
