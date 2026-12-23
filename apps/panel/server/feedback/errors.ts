/**
 * The last few errors, kept in memory only, for a report's "Recent panel errors" (#409).
 * Nothing is written to disk or sent anywhere; a restart forgets them.
 */

export interface RecentError {
  /** ISO time. */
  at: string
  message: string
  /** The request's path, without its query, for errors while answering one. */
  route?: string
  status?: number
}

export const RECENT_ERRORS = 20
/** A message longer than this is cut, so one error can't crowd out the rest. */
const MAX_MESSAGE = 500

export class ErrorRing {
  private items: RecentError[] = []

  constructor(private readonly size = RECENT_ERRORS) {}

  add(e: RecentError) {
    const message =
      e.message.length > MAX_MESSAGE ? `${e.message.slice(0, MAX_MESSAGE)}…` : e.message
    this.items.push({ ...e, message })
    if (this.items.length > this.size) this.items.splice(0, this.items.length - this.size)
  }

  /** Oldest first. */
  list(): RecentError[] {
    return [...this.items]
  }

  clear() {
    this.items = []
  }
}

/** The status an error would answer with: an H3Error's, or 500 for anything thrown. */
export function statusOf(err: unknown): number {
  const s = (err as { statusCode?: unknown } | null)?.statusCode
  return typeof s === 'number' ? s : 500
}

/** One line saying what went wrong: the error's name and message, as the log would show. */
export function describeError(err: unknown): string {
  if (err instanceof Error) {
    const cause = err.cause instanceof Error ? ` (cause: ${err.cause.message})` : ''
    const name = err.name && err.name !== 'Error' ? `${err.name}: ` : ''
    return `${name}${err.message}${cause}`.replace(/\s+/g, ' ').trim()
  }
  return String(err)
}

const ring = new ErrorRing()

type ServerErrorListener = (err: unknown, route?: string) => void
const listeners: ServerErrorListener[] = []

/** Hears every error `recordServerError` keeps, such as for telemetry's error reports (#412). */
export function onServerError(fn: ServerErrorListener) {
  listeners.push(fn)
}

/** The panel's own ring of server errors. */
export const serverErrors = () => ring

/**
 * Keeps an error that reached Nitro's error hook, if it's the server's fault: a 4xx is the
 * panel answering as designed, so it isn't kept.
 */
export function recordServerError(err: unknown, route?: string) {
  const status = statusOf(err)
  if (status < 500) return
  const path = route?.split('?')[0]
  ring.add({
    at: new Date().toISOString(),
    message: describeError(err),
    ...(path ? { route: path } : {}),
    status,
  })
  for (const fn of listeners) {
    try {
      fn(err, path)
    } catch {
      // A listener's own failure must never become another error here.
    }
  }
}
