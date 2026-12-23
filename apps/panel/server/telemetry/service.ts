/**
 * Opt-in telemetry (#406, #412). Off unless the Owner switches it on under System, Telemetry.
 * Two switches: Usage statistics (a summary once a day, and once after an update) and
 * Automatic error reports (scrubbed errors as they happen, at most 20 different ones a day).
 * Every payload is checked against the public schema in @flytower/protocol before it leaves,
 * and the last 10 sends are kept exactly as they went so the Owner can read them.
 */
import {
  TELEMETRY_ERRORS_PER_DAY,
  TELEMETRY_SCHEMA,
  TelemetryErrors,
  TelemetryUsage,
  errorSignature,
  type TelemetryError,
} from '@flytower/protocol'
import { getSetting, setSetting } from '../settings'
import type { DbOrTx } from '../db'

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

/** What the panel remembers about telemetry, in the `telemetry` setting. */
export interface TelemetrySettings {
  usage: boolean
  errors: boolean
  /** The random id sends go under; made when a switch is first turned on. */
  id: string | null
  /** When the last usage summary went, so the next waits a day. */
  lastUsageAt: number | null
  /** The version that summary came from, so an update sends one straight away. */
  lastVersion: string | null
  /** The UTC day the error counts below are for. */
  day: string
  /** Signatures of the errors sent today: repeats of these don't count against the limit. */
  sentToday: string[]
}

export interface TelemetrySend {
  at: number
  kind: 'usage' | 'errors' | 'delete'
  /** The HTTP status, or null when Flytower couldn't be reached. */
  status: number | null
  /** Exactly what was sent. */
  payload: unknown
}

/** The sends the settings page lists. */
export const TELEMETRY_LOG_SIZE = 10
/** Errors wait this long so a burst goes as one send. */
export const ERROR_FLUSH_MS = 60_000
const DAY_MS = 24 * 60 * 60_000
/** A daily send may go a little early, so a timer that fires on the hour doesn't skip a day. */
const DAILY_SLACK_MS = 30 * 60_000

/** Everything in a usage summary but the parts the service fills in. */
export type UsageFacts = Omit<TelemetryUsage, 'schema' | 'kind' | 'id' | 'reason'>
/** An error as it was caught, before it's counted and versioned. */
export type CaughtError = Omit<TelemetryError, 'count' | 'version'>

export interface TelemetryDeps {
  db: DbOrTx
  /** Flytower's telemetry endpoint; empty in a build without one, which hides telemetry. */
  url: () => string
  version: () => string
  /** The facts for a usage summary, gathered now. */
  usage: () => Promise<UsageFacts>
  /** Scrubs error text with what the panel knows (its domains, servers, people, players). */
  scrub: (texts: string[]) => string[]
  fetch?: Fetch
  now?: () => number
  /** Lets tests flush by hand. */
  schedule?: (fn: () => void, ms: number) => void
}

const DEFAULTS: TelemetrySettings = {
  usage: false,
  errors: false,
  id: null,
  lastUsageAt: null,
  lastVersion: null,
  day: '',
  sentToday: [],
}

const newId = () => crypto.randomUUID().replace(/-/g, '')

export class TelemetryService {
  private queue = new Map<string, TelemetryError>()
  private flushTimer = false
  private sending: Promise<unknown> = Promise.resolve()

  constructor(private deps: TelemetryDeps) {}

  /** Whether this build can send telemetry at all. */
  available(): boolean {
    return !!this.deps.url()
  }

  settings(): TelemetrySettings {
    return { ...DEFAULTS, ...getSetting(this.deps.db, 'telemetry') }
  }

  log(): TelemetrySend[] {
    return getSetting(this.deps.db, 'telemetry.log') ?? []
  }

  private save(next: TelemetrySettings) {
    setSetting(this.deps.db, 'telemetry', next)
  }

  private now() {
    return (this.deps.now ?? Date.now)()
  }

  /** Turns either switch on or off. Turning one on for the first time makes the id. */
  set(change: { usage?: boolean; errors?: boolean }): TelemetrySettings {
    const s = this.settings()
    const next = { ...s, ...change }
    if ((next.usage || next.errors) && !next.id) next.id = newId()
    if (!next.errors) this.queue.clear()
    this.save(next)
    // Straight away on switching on, so the Owner sees the first send in the list.
    if (next.usage && !s.usage) void this.sendUsage('daily')
    return next
  }

  /** At start: one summary after an update, or the daily one if it's due. */
  async start() {
    const s = this.settings()
    if (!s.usage || !this.available()) return
    if (s.lastVersion && s.lastVersion !== this.deps.version()) await this.sendUsage('update')
    else await this.tick()
  }

  /** Called every hour: sends the daily summary once a day has passed. */
  async tick() {
    const s = this.settings()
    if (!s.usage || !this.available()) return
    if (s.lastUsageAt && this.now() - s.lastUsageAt < DAY_MS - DAILY_SLACK_MS) return
    await this.sendUsage('daily')
  }

  /** The summary that would be sent now, for "See what's sent". */
  async previewUsage(): Promise<TelemetryUsage> {
    const facts = await this.deps.usage()
    return TelemetryUsage.parse({
      schema: TELEMETRY_SCHEMA,
      kind: 'usage',
      id: this.settings().id ?? 'not-made-until-switched-on',
      reason: 'daily',
      ...facts,
    })
  }

  async sendUsage(reason: 'daily' | 'update') {
    const s = this.settings()
    if (!s.usage || !s.id || !this.available()) return
    const payload = TelemetryUsage.parse({
      schema: TELEMETRY_SCHEMA,
      kind: 'usage',
      id: s.id,
      reason,
      ...(await this.deps.usage()),
    })
    const status = await this.post('usage', this.deps.url(), payload)
    if (status !== null && status < 300) {
      this.save({ ...this.settings(), lastUsageAt: this.now(), lastVersion: payload.version })
    }
  }

  /** Counts an error for the next send, if error reports are on. */
  record(e: CaughtError) {
    if (!this.available() || !this.settings().errors) return
    const [message, stack, route] = this.deps.scrub([e.message, e.stack, e.route])
    const error: TelemetryError = {
      ...e,
      message: (message || e.type).slice(0, 1000),
      stack: (stack ?? '').slice(0, 4000),
      route: (route ?? '').slice(0, 200),
      version: this.deps.version(),
      count: 1,
    }
    const key = errorSignature(error)
    const queued = this.queue.get(key)
    if (queued) queued.count = Math.min(queued.count + 1, 1_000_000)
    else if (this.queue.size < 100) this.queue.set(key, error)
    if (!this.flushTimer) {
      this.flushTimer = true
      const schedule = this.deps.schedule ?? ((fn, ms) => setTimeout(fn, ms).unref())
      schedule(() => {
        this.flushTimer = false
        void this.flush()
      }, ERROR_FLUSH_MS)
    }
  }

  /** What's waiting to be sent, for "See what's sent". */
  pendingErrors(): TelemetryError[] {
    return [...this.queue.values()]
  }

  /**
   * Sends what's queued: repeats of errors already sent today always go (as counts), new ones
   * until today's 20 are used. Anything past that is dropped.
   */
  async flush() {
    const s = this.settings()
    const items = [...this.queue.entries()]
    this.queue.clear()
    if (!s.errors || !s.id || !this.available() || !items.length) return
    const today = new Date(this.now()).toISOString().slice(0, 10)
    const sent = new Set(s.day === today ? s.sentToday : [])
    const batch: TelemetryError[] = []
    for (const [key, e] of items) {
      if (sent.has(key)) batch.push(e)
      else if (sent.size < TELEMETRY_ERRORS_PER_DAY) {
        sent.add(key)
        batch.push(e)
      }
    }
    if (!batch.length) return
    const payload = TelemetryErrors.parse({
      schema: TELEMETRY_SCHEMA,
      kind: 'errors',
      id: s.id,
      errors: batch.slice(0, TELEMETRY_ERRORS_PER_DAY),
    })
    this.save({ ...this.settings(), day: today, sentToday: [...sent] })
    await this.post('errors', this.deps.url(), payload)
  }

  /**
   * "Delete what was sent": asks Flytower to delete the error reports under this id, then
   * starts a new one. Usage statistics are sent with the id, but Flytower doesn't store it with them.
   */
  async deleteSent(): Promise<{ ok: boolean; status: number | null }> {
    const s = this.settings()
    if (!s.id) return { ok: true, status: null }
    const status = await this.post('delete', `${this.deps.url()}/delete`, { id: s.id })
    const ok = status !== null && status < 300
    if (ok) {
      this.queue.clear()
      this.save({
        ...this.settings(),
        id: s.usage || s.errors ? newId() : null,
        day: '',
        sentToday: [],
      })
    }
    return { ok, status }
  }

  /** Posts one payload, one at a time, and keeps it in the log whatever happens. */
  private post(kind: TelemetrySend['kind'], url: string, payload: unknown): Promise<number | null> {
    const run = async () => {
      let status: number | null = null
      try {
        const res = await (this.deps.fetch ?? fetch)(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'user-agent': `Flytower/${this.deps.version()}`,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(30_000),
        })
        status = res.status
        await res.body?.cancel().catch(() => {})
      } catch {
        status = null
      }
      const entry: TelemetrySend = { at: this.now(), kind, status, payload }
      setSetting(this.deps.db, 'telemetry.log', [entry, ...this.log()].slice(0, TELEMETRY_LOG_SIZE))
      return status
    }
    const next = this.sending.then(run, run)
    this.sending = next.catch(() => null)
    return next
  }
}

/** A stack trace with only the frames, and each path cut to the part inside Flytower. */
export function shortStack(stack: string | undefined): string {
  if (!stack) return ''
  return stack
    .split('\n')
    .filter((l) => /^\s+at /.test(l))
    .slice(0, 20)
    .map((l) =>
      l
        .trim()
        .replace(/(?:file:\/\/)?\/[^\s():]*?\/(node_modules\/|\.output\/|apps\/panel\/)/g, '$1')
        .replace(/(?<=^|[\s(])(?:file:\/\/)?\/(?:[^\s():/]+\/)+([^\s():/]+:\d+)/g, '$1'),
    )
    .join('\n')
}
