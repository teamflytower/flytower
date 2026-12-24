import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { schema } from '../../../db'
import { probeFits } from '../../../../shared/probe'

const Params = z.object({ name: z.string().max(40) })
const Body = z.object({ on: z.boolean() }).strict()

/** Turns flytower-probe on or off for the server, from its next start. */
export default defineEventHandler(async (event) => {
  await requireServerPermission(event, 'settings.edit')
  const { user } = await requireUser(event)
  const { name } = await getValidatedRouterParams(event, Params.parse)
  const body = await readValidatedBody(event, Body.parse)
  const server = findServer(name)
  if (server.probe === body.on) return { changed: false }
  if (probeFits(server.mcVersion, server.javaMajor)) {
    await agent('server.configure', { name, probe: body.on })
  }
  useDb().update(schema.servers).set({ probe: body.on }).where(eq(schema.servers.name, name)).run()
  syncProbes()
  // Lag alerts come from the probe: close a bout that's still open.
  if (!body.on) useLagWatcher().clear(name, 'Tick timing was turned off.')
  audit(user.id, 'server.probe', name, { on: body.on })
  return { changed: true }
})
