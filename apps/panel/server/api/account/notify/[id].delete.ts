import { z } from 'zod'

const Params = z.object({ id: z.coerce.number().int() })

/** Removes one of your own channels. */
export default defineEventHandler(async (event) => {
  await requireSignedIn(event)
  const { user } = await requireElevated(event)
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const removed = await notifyHttp(() => useNotify().removePersonal(user.id, id))
  audit(user.id, 'notify.personal.remove', null, { name: removed.name, kind: removed.kind })
  return { ok: true }
})
