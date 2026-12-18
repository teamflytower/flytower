import type { H3Event } from 'h3'
import { loadAccess } from '../auth/access'
import {
  authenticateKey,
  bearerChallenge,
  bearerToken,
  INTERNAL_HEADER,
  isInternalCall,
} from '../auth/api-keys'
import { needsSetup } from '../auth/setup-token'

const ALWAYS_OPEN = new Set([
  '/api/health',
  '/api/auth/state',
  '/api/auth/logout',
  // The sign-in, setup and status pages show the install's name and logo.
  '/api/branding',
  // Discord calls this; it checks Discord's signature before doing anything.
  '/api/discord/interactions',
])
/**
 * The session route nuxt-auth-utils adds, which answers for the cookie alone. Only this: a new
 * route under /api/_ still goes through the checks below.
 */
const MODULE_ROUTES = new Set(['/api/_auth/session'])
const READ_ONLY = new Set(['GET', 'HEAD', 'OPTIONS'])
/** Public status pages; each route checks that the server's page is on. */
const PUBLIC_PREFIX = '/api/public/'
const SETUP_ROUTES = new Set([
  '/api/setup/token',
  '/api/passkeys/register-options',
  '/api/passkeys/register',
])
const SIGN_IN_ROUTES = new Set([
  '/api/auth/login-options',
  '/api/auth/login',
  '/api/auth/recovery',
  // Opening an invite link.
  '/api/join',
])
const ENROL_ROUTES = new Set(['/api/passkeys/register-options', '/api/passkeys/register'])

/**
 * Closes the API by default. Before setup only the setup routes answer; after a recovery-code
 * sign-in only passkey enrolment does; everything else needs a session. Routes still check
 * what they need themselves; this is the backstop for any route that forgets.
 */
export default defineEventHandler(async (event) => {
  const path = getRequestURL(event).pathname
  // The MCP server sits at /mcp, where clients expect it, but is checked like the API.
  if (!path.startsWith('/api/') && path !== '/mcp') return
  // Changes only come from the panel's own pages. Session cookies are SameSite=Strict, but
  // that still lets in pages on sibling hostnames, such as a server's own address. Discord
  // calls the interactions route from its servers, with no Origin.
  if (
    !READ_ONLY.has(event.method) &&
    fromAnotherSite(
      getRequestHeader(event, 'origin'),
      getRequestHost(event, { xForwardedHost: true }),
    )
  ) {
    throw createError({ statusCode: 403, statusMessage: 'That request came from another site.' })
  }
  if (MODULE_ROUTES.has(path) || path.startsWith('/api/_nuxt_icon/') || ALWAYS_OPEN.has(path))
    return
  if (path.startsWith(PUBLIC_PREFIX)) return

  if (needsSetup(useDb())) {
    if (SETUP_ROUTES.has(path)) return
    throw createError({ statusCode: 403, statusMessage: 'Finish setup first.' })
  }
  const token = bearerToken(getRequestHeader(event, 'authorization'))
  // MCP clients need to be told a key is what's missing (RFC 6750), however the 401 comes.
  if (bearerChallenge(path, token !== null)) {
    setResponseHeader(event, 'WWW-Authenticate', 'Bearer realm="flytower"')
  }
  if (token) return useApiKey(event, path, token)
  if (SIGN_IN_ROUTES.has(path)) return

  const session = await getUserSession(event)
  // Someone who opened a valid invite link may create the passkey they'll join with.
  if (!session.user && session.inviteId !== undefined && ENROL_ROUTES.has(path)) return
  if (!session.user) throw createError({ statusCode: 401, statusMessage: 'Sign in first.' })
  // Someone removed since signing in is signed out at once, whatever their cookie says.
  const access = loadAccess(useDb(), session.user.id, session.sessionVersion)
  if (!access) {
    await clearUserSession(event)
    throw createError({ statusCode: 401, statusMessage: 'Sign in first.' })
  }
  event.context.access = access
  if (session.mustEnrolPasskey && !ENROL_ROUTES.has(path)) {
    throw createError({ statusCode: 403, statusMessage: 'Add a new passkey first.' })
  }
})

/** A request with an API key: no cookie session, the key's own access and rate limit. */
function useApiKey(event: H3Event, path: string, token: string) {
  const check = authenticateKey(useDb(), path, token, clientIp(event))
  if (!check.ok) {
    // Bad tokens count per address, so guessing (hopeless anyway) is slowed down as well.
    if (check.status === 401) withRetryAfter(event, () => limit(event, 'api-key-auth', 20))
    throw createError({ statusCode: check.status, statusMessage: check.reason })
  }
  // An MCP tool's own call to the API was counted when the MCP request came in.
  if (!isInternalCall(getRequestHeader(event, INTERNAL_HEADER))) {
    withRetryAfter(event, () => limitKey(check.actor.keyId))
  }
  event.context.apiKey = check.actor
  event.context.access = check.actor.access
}

function withRetryAfter(event: H3Event, fn: () => void) {
  try {
    fn()
  } catch (err) {
    const retry = (err as { data?: { retryAfter?: number } }).data?.retryAfter
    if (retry) setResponseHeader(event, 'Retry-After', retry)
    throw err
  }
}
