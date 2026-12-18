import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { schema } from '../db'
import { can } from '../../shared/permissions'
import { currentGrants, mayGrant, mayManageAccess, PeopleError } from '../auth/people'

/** Runs a people change, turning PeopleError into the right HTTP answer. */
export function peopleCall<T>(fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    if (e instanceof PeopleError)
      throw createError({ statusCode: e.status, statusMessage: e.message })
    throw e
  }
}

/** The address an invite or setup link points at, on this panel. */
export function panelLink(event: H3Event, path: string, token: string): string {
  return `${getRequestURL(event, { xForwardedHost: true, xForwardedProto: true }).origin}${path}#token=${token}`
}

/**
 * For a server's Access section: Manage people anywhere, or Manage who has access on this
 * server. Called after `requireServerPermission(event, 'server.view')`.
 */
export function requireAccessManager(event: H3Event, server: string) {
  if (!mayManageAccess(eventAccess(event), server)) {
    throw createError({
      statusCode: 403,
      statusMessage: "You can't change who has access to this server.",
    })
  }
}

/**
 * Whose keys this request may see and change: the person's own, or (with Manage people) a
 * service account's or anyone's. Making keys for a service account also needs the standing
 * to change what it can do, so nobody borrows access they couldn't hand out themselves.
 */
export async function requireKeyOwner(event: H3Event, ownerId: number | undefined, making = false) {
  const { session, access } = await requireSignedIn(event)
  const self = session.user.id
  if (ownerId === undefined || ownerId === self) return { self, ownerId: self, access }
  if (!can(access, 'people.manage')) {
    throw createError({ statusCode: 403, statusMessage: "You can't manage other people's keys." })
  }
  const db = useDb()
  const owner = db.select().from(schema.users).where(eq(schema.users.id, ownerId)).get()
  if (!owner) throw createError({ statusCode: 404, statusMessage: 'No such person.' })
  if (making) {
    if (owner.kind !== 'service') {
      throw createError({
        statusCode: 403,
        statusMessage: 'People make their own keys, under Your account.',
      })
    }
    if (!currentGrants(db, ownerId).every((g) => mayGrant(db, access, g))) {
      throw createError({
        statusCode: 403,
        statusMessage: "You can't make keys for a service account with more access than you.",
      })
    }
  }
  return { self, ownerId, access }
}

/** A member's name, for Activity. */
export function ownerName(id: number): string | null {
  return (
    useDb()
      .select({ name: schema.users.name })
      .from(schema.users)
      .where(eq(schema.users.id, id))
      .get()?.name ?? null
  )
}
