import { eq } from 'drizzle-orm'
import { schema } from '../../db'

/** Puts the Getting started list away for the signed-in person. */
export default defineEventHandler(async (event) => {
  const { session } = await requirePerson(event)
  useDb()
    .update(schema.users)
    .set({ gettingStartedHiddenAt: new Date() })
    .where(eq(schema.users.id, session.user.id))
    .run()
  return { ok: true }
})
