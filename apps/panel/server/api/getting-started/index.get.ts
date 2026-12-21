import { and, count, eq, isNotNull, ne } from 'drizzle-orm'
import { gettingStarted } from '../../../shared/getting-started'
import { schema } from '../../db'

/** The signed-in person's Getting started list, and whether they put it away. */
export default defineEventHandler(async (event) => {
  const { session, access } = await requirePerson(event)
  const db = useDb()
  const one = (n: { n: number } | undefined) => n?.n ?? 0
  const me = db
    .select({ hiddenAt: schema.users.gettingStartedHiddenAt })
    .from(schema.users)
    .where(eq(schema.users.id, session.user.id))
    .get()
  const items = gettingStarted(access, {
    servers: one(db.select({ n: count() }).from(schema.servers).get()),
    serversWithAddress: one(
      db
        .select({ n: count() })
        .from(schema.servers)
        .where(isNotNull(schema.servers.hostname))
        .get(),
    ),
    people: one(
      db
        .select({ n: count() })
        .from(schema.users)
        .where(and(eq(schema.users.kind, 'person'), ne(schema.users.id, session.user.id)))
        .get(),
    ),
    invites: one(db.select({ n: count() }).from(schema.invites).get()),
    channels: one(db.select({ n: count() }).from(schema.notifyChannels).get()),
    offsiteTargets: one(db.select({ n: count() }).from(schema.backupTargets).get()),
  })
  return { hidden: !!me?.hiddenAt, items }
})
