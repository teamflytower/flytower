import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { schema } from '../../../db'
import { MAX_SLEEP_MINUTES, MIN_SLEEP_MINUTES } from '../../../../shared/sleep'

const Params = z.object({ name: z.string().max(40) })
const Body = z
  .object({ after: z.number().int().min(MIN_SLEEP_MINUTES).max(MAX_SLEEP_MINUTES).nullable() })
  .strict()

/** Sleep when empty (#385): minutes with nobody on before the server stops, or null for off. */
export default defineEventHandler(async (event) => {
  await requireServerPermission(event, 'settings.edit')
  const { user } = await requireUser(event)
  const { name } = await getValidatedRouterParams(event, Params.parse)
  const body = await readValidatedBody(event, Body.parse)
  const server = findServer(name)
  if (server.sleepAfter === body.after) return { changed: false }
  useDb()
    .update(schema.servers)
    .set({ sleepAfter: body.after, ...(body.after === null ? { asleepSince: null } : {}) })
    .where(eq(schema.servers.name, name))
    .run()
  useSleeper().changed(name)
  audit(user.id, 'server.sleep', name, { after: body.after })
  return { changed: true }
})
