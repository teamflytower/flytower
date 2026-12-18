import { z } from 'zod'
import { createServiceAccount } from '../../../auth/api-keys'
import { roleNameOf } from '../../../auth/people'

const Body = z.object({
  name: z.string().trim().min(1).max(40),
  roleId: z.string().min(1).max(64),
  server: z.string().max(40).nullable(),
})

/**
 * Makes a service account (a member that never signs in and acts through API keys) with its
 * first role, in one go.
 */
export default defineEventHandler(async (event) => {
  const { access } = await requirePermission(event, 'people.manage')
  const { user } = await requireElevated(event)
  const { name, roleId, server } = await readValidatedBody(event, Body.parse)
  const db = useDb()
  const account = peopleCall(() => createServiceAccount(db, access, name, { roleId, server }))
  audit(user.id, 'people.service_created', null, {
    person: account.name,
    role: roleId,
    roleName: roleNameOf(db, roleId),
    server,
  })
  return { id: account.id, name: account.name }
})
