import { z } from 'zod'
import { createServiceAccount } from '../../../auth/api-keys'

const Body = z.object({ name: z.string().trim().min(1).max(40) })

/** Makes a service account: a member that never signs in and acts through API keys. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'people.manage')
  const { user } = await requireElevated(event)
  const { name } = await readValidatedBody(event, Body.parse)
  const account = peopleCall(() => createServiceAccount(useDb(), name))
  audit(user.id, 'people.service_created', null, { person: account.name })
  return { id: account.id, name: account.name }
})
