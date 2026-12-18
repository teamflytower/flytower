import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { schema } from '../db'
import { loadAccess } from '../auth/access'
import type { KeyActor } from '../auth/api-keys'
import { can, type Access, type Permission, type ServerPermission } from '../../shared/permissions'
import { SECTION_NAMES, SECTION_PERMISSIONS } from '../spec/sections'
import type { UpdatesSnapshot } from '../../shared/updates'

/**
 * Requires a signed-in person who still exists, and returns their session and access.
 * For routes any signed-in person may use (their own account, passkeys, look-ups).
 */
export async function requireSignedIn(event: H3Event) {
  // An API key acts as its owner, with the key's (narrower) access; see middleware/auth.ts.
  const key = apiKeyOf(event)
  if (key) return { session: { user: key.user }, access: key.access }
  const session = await requireUserSession(event)
  // The auth middleware usually loaded it already for this request.
  const cached = event.context.access as Access | undefined
  const access = cached ?? loadAccess(useDb(), session.user.id, session.sessionVersion)
  if (!access) {
    await clearUserSession(event)
    throw createError({ statusCode: 401, statusMessage: 'Sign in first.' })
  }
  event.context.access = access
  return { session, access }
}

/**
 * Requires `permission`, on `server` when given. A person who can't see the server gets the
 * same 404 as for a server that doesn't exist, so names don't leak.
 */
export async function requirePermission(event: H3Event, permission: Permission, server?: string) {
  const result = await requireSignedIn(event)
  const { access } = result
  if (
    server !== undefined &&
    !can(access, 'server.view', server) &&
    !can(access, permission, server)
  ) {
    throw createError({ statusCode: 404, statusMessage: 'No such server.' })
  }
  if (!can(access, permission, server)) {
    throw createError({ statusCode: 403, statusMessage: "You don't have permission to do that." })
  }
  return result
}

/** Shorthand for server routes: the server comes from the `name` route parameter. */
export async function requireServerPermission(event: H3Event, permission: Permission) {
  const server = getRouterParam(event, 'name') ?? ''
  const result = await requirePermission(event, permission, server)
  return { ...result, server }
}

/**
 * Requires every permission a spec change needs (see spec/sections.ts). A change that touches
 * nothing still needs one of them, so people who can only look can't start applies.
 */
export function requireSpecChange(event: H3Event, server: string, needs: ServerPermission[]) {
  const access = eventAccess(event)
  if (!needs.length) {
    if (Object.values(SECTION_PERMISSIONS).some((p) => can(access, p, server))) return
    throw createError({ statusCode: 403, statusMessage: "You can't change this server." })
  }
  const missing = needs.find((p) => !can(access, p, server))
  if (missing) {
    throw createError({
      statusCode: 403,
      statusMessage: `You can't change this server's ${SECTION_NAMES[missing] ?? 'settings'}.`,
    })
  }
}

/**
 * Requires a person signed in with their own session, never an API key: for their account,
 * passkeys, recovery codes and keys. The auth middleware keeps keys off these paths too; this
 * holds even if a path slips past it.
 */
export async function requirePerson(event: H3Event) {
  if (apiKeyOf(event)) {
    throw createError({ statusCode: 403, statusMessage: "API keys can't be used for this." })
  }
  return requireSignedIn(event)
}

/** The signed-in person, or the owner of the API key the request came in with. */
export async function requireUser(event: H3Event) {
  return (await requireSignedIn(event)).session
}

/** The API key this request came in with, if any. */
export function apiKeyOf(event: H3Event): KeyActor | undefined {
  return event.context.apiKey as KeyActor | undefined
}

/** The access loaded for this request by one of the helpers above. */
export function eventAccess(event: H3Event): Access {
  const access = event.context.access as Access | undefined
  if (!access) throw new Error('eventAccess() before requireSignedIn()')
  return access
}

/**
 * Whether this person may follow job `id`: jobs for a server need `server.view` on it. The
 * only jobs for no server unpack an upload for a new server, so they need `servers.create`.
 * A job that doesn't exist yet can't be followed, so nobody can wait on ids to come.
 */
export function canSeeJob(access: Access, id: number): boolean {
  const row = useDb()
    .select({ server: schema.jobs.server })
    .from(schema.jobs)
    .where(eq(schema.jobs.id, id))
    .get()
  if (!row) return false
  return row.server === null
    ? can(access, 'servers.create')
    : can(access, 'server.view', row.server)
}

/** The update check's findings, with only the servers this person can see. */
export function visibleUpdates(snapshot: UpdatesSnapshot, access: Access): UpdatesSnapshot {
  return {
    ...snapshot,
    servers: Object.fromEntries(
      Object.entries(snapshot.servers).filter(([name]) => can(access, 'server.view', name)),
    ),
  }
}
