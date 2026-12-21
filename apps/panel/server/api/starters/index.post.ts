import { z } from 'zod'
import { parseStarter } from '../../starters/load'

const Body = z.object({ yaml: z.string().max(256 * 1024) })

/** Adds a starter from YAML, such as one downloaded from another panel. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'servers.create')
  const { user } = await requireUser(event)
  const { yaml } = await readValidatedBody(event, Body.parse)
  const parsed = parseStarter(yaml)
  if (!parsed.ok) return parsed
  const id = saveStarter(() => useSavedStarters().add(parsed.starter))
  audit(user.id, 'starter.add', id, { title: parsed.starter.title })
  return { ok: true as const, id }
})
