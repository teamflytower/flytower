import { z } from 'zod'
import { specFromServer } from '../../../spec/from-server'
import { starterFromSpec } from '../../../starters/saved'

const Params = z.object({ name: z.string().max(40) })
const Body = z.object({
  title: z.string().trim().min(1).max(40),
  description: z.string().trim().min(1).max(80),
})

/** Saves a server as a starter: its loader, version, settings and content, without its name, port or address. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'servers.create')
  await requireServerPermission(event, 'server.view')
  const { user } = await requireUser(event)
  const { name } = await getValidatedRouterParams(event, Params.parse)
  const { title, description } = await readValidatedBody(event, Body.parse)
  const spec = specFromServer(
    findServer(name),
    await readProperties(name),
    useOffsite().targets(),
    useSchedules().tasks(name),
  )
  const id = saveStarter(() => useSavedStarters().add(starterFromSpec(spec, title, description)))
  audit(user.id, 'starter.save', id, { server: name, title })
  return { ok: true as const, id }
})
