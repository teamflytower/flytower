import { PersonalInput } from '../../../notify'

/** Adds one of your own channels. It sends data off the machine, so it needs a passkey check. */
export default defineEventHandler(async (event) => {
  await requireSignedIn(event)
  const { user } = await requireElevated(event)
  const body = await readValidatedBody(event, PersonalInput.parse)
  const added = await notifyHttp(() => useNotify().addPersonal(user.id, body))
  audit(user.id, 'notify.personal.add', null, {
    name: added.name,
    kind: added.kind,
    target: added.target,
    events: added.events,
  })
  return added
})
