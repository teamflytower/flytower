/**
 * The last errors this browser saw, in memory only, for a report's "Recent panel errors"
 * (#409). Nothing here is stored or sent; the report form passes them to
 * /api/feedback/diagnostics, which scrubs them with everything else.
 */

export interface BrowserError {
  /** ISO time. */
  at: string
  message: string
  /** The page it happened on. */
  route?: string
  /** For a failed request: its status, or none when the network failed. */
  status?: number
}

const SIZE = 20
const MAX_MESSAGE = 300
const errors: BrowserError[] = []

export function recordError(e: Omit<BrowserError, 'at'> & { at?: string }) {
  const message = e.message.replace(/\s+/g, ' ').trim()
  errors.push({
    ...e,
    at: e.at ?? new Date().toISOString(),
    message: message.length > MAX_MESSAGE ? `${message.slice(0, MAX_MESSAGE)}…` : message,
  })
  if (errors.length > SIZE) errors.splice(0, errors.length - SIZE)
}

/** Oldest first. */
export const recentErrors = (): BrowserError[] => [...errors]

export interface DiagnosticsFor {
  kind?: 'bug' | 'idea'
  /** The server the report is about, when it comes from a server's page. */
  server?: string | null
  /** The page; the current one if left out. */
  page?: string
}

/**
 * The query for GET /api/feedback/diagnostics: what only the browser knows (the page, the
 * screen, the theme and its recent errors), for the server to scrub with the rest.
 */
export function diagnosticsQuery(o: DiagnosticsFor = {}): Record<string, string> {
  const q: Record<string, string> = {}
  if (o.kind) q.kind = o.kind
  if (o.server) q.server = o.server
  if (typeof window === 'undefined') return q
  q.page = o.page ?? window.location.pathname
  q.screen = `${window.screen.width}x${window.screen.height}`
  q.theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  const list = recentErrors()
  if (list.length) q.errors = JSON.stringify(list)
  return q
}
