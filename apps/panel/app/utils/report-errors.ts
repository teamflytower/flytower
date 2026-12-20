/**
 * A one-line message for an error worth offering to report (#411), or null for one that
 * isn't: cancelled requests, and answers the server meant (signed out, not allowed, bad input).
 */
export function describeError(err: unknown): string | null {
  if (!err) return null
  const e = err as { name?: string; message?: string; statusCode?: number; status?: number }
  if (e.name === 'AbortError') return null
  const status = e.statusCode ?? e.status
  if (typeof status === 'number' && status < 500) return null
  const message = String(typeof err === 'string' ? err : (e.message ?? err)).trim()
  if (!message || /ResizeObserver loop/.test(message)) return null
  return message.split('\n')[0]!.slice(0, 300)
}
