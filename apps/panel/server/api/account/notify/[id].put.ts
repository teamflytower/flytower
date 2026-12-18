import { z } from 'zod'
import { PersonalPatch } from '../../../notify'

const Params = z.object({ id: z.coerce.number().int() })

/** Changes one of your own channels. Leave the address or token out to keep the saved one. */
export default defineEventHandler(async (event) => {
  await requireSignedIn(event)
  const { user } = await requireElevated(event)
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const body = await readValidatedBody(event, PersonalPatch.parse)
  const changed = await notifyHttp(() => useNotify().updatePersonal(user.id, id, body))
  audit(user.id, 'notify.personal.edit', null, {
    name: changed.name,
    kind: changed.kind,
    target: changed.target,
    events: changed.events,
    enabled: changed.enabled,
    newAddress: !!body.url,
  })
  return changed
})
