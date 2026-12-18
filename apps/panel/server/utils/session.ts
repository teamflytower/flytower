import type { H3Event } from 'h3'
import { keyElevation } from '../auth/api-keys'

/**
 * Requires a signed-in user who has re-confirmed with a passkey in the last 5 minutes. An API
 * key has no passkey to tap, so it gets through only when made with destructive actions on.
 */
export async function requireElevated(event: H3Event) {
  const key = apiKeyOf(event)
  if (key) {
    const check = keyElevation(key)
    if (check.ok) return { user: key.user }
    throw createError({ statusCode: 403, statusMessage: check.reason })
  }
  const session = await requireUserSession(event)
  if (!session.elevatedUntil || session.elevatedUntil < Date.now()) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Confirm with your passkey first.',
      data: { elevate: true },
    })
  }
  return session
}

export const ELEVATION_MS = 5 * 60_000
