import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { schema } from '../db'
import { mayManageAccess, PeopleError } from '../auth/people'
import { checkKeyOwner } from '../auth/api-keys'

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
 * Whose keys this request may see and change (see checkKeyOwner). Only a person signed in
 * with their own session: a key can never see or make keys.
 */
export async function requireKeyOwner(event: H3Event, ownerId: number | undefined, making = false) {
  const { session, access } = await requirePerson(event)
  const self = session.user.id
  const owner = peopleCall(() => checkKeyOwner(useDb(), self, access, ownerId, making))
  return { self, ownerId: owner, access }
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
