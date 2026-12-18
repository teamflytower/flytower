/**
 * Which API key the current request came in with, for the audit table's `api_key` column.
 * The server sets the source at start-up (server/plugins/request-key.ts); elsewhere, such
 * as in tests and drizzle-kit, nothing is behind it.
 */
let source: () => string | null = () => null

export function setApiKeySource(fn: () => string | null) {
  source = fn
}

export function currentApiKeyName(): string | null {
  try {
    return source()
  } catch {
    return null
  }
}
