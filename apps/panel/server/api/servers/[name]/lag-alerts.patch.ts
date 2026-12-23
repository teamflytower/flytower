import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { schema } from '../../../db'
import { LagAlertsInput } from '../../../../shared/lag-alerts'

const Params = z.object({ name: z.string().max(40) })

/** Sets when the server's lag alerts are sent (#422). */
export default defineEventHandler(async (event) => {
  await requireServerPermission(event, 'settings.edit')
  const { user } = await requireUser(event)
  const { name } = await getValidatedRouterParams(event, Params.parse)
  const body = await readValidatedBody(event, LagAlertsInput.parse)
  findServer(name)
  useDb().update(schema.servers).set({ lagAlerts: body }).where(eq(schema.servers.name, name)).run()
  // Turning them off sends the all-clear for a bout that's still open.
  if (!body.on) useLagWatcher().clear(name)
  audit(user.id, 'server.lag_alerts', name, body)
  return { changed: true }
})
