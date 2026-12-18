import { z } from 'zod'
import { createKey } from '../../auth/api-keys'
import { isPermission, type Permission } from '../../../shared/permissions'
import { KEY_EXPIRY_DAYS, type KeyExpiry } from '../../../shared/api-keys'

const Body = z.object({
  owner: z.number().int().positive().optional(),
  name: z.string().trim().min(1).max(60),
  permissions: z
    .array(z.string().refine(isPermission, 'Unknown permission.'))
    .max(64)
    .nullable()
    .transform((ps) => ps as Permission[] | null),
  servers: z.array(z.string().max(40)).max(200).nullable(),
  destructive: z.boolean().default(false),
  expires: z.enum(Object.keys(KEY_EXPIRY_DAYS) as [KeyExpiry, ...KeyExpiry[]]),
})

/** Makes an API key. The token is in the answer, and that's the only time it's shown. */
export default defineEventHandler(async (event) => {
  const body = await readValidatedBody(event, Body.parse)
  const { self, ownerId } = await requireKeyOwner(event, body.owner, true)
  await requireElevated(event)
  const db = useDb()
  const made = peopleCall(() => createKey(db, ownerId, body, self))
  audit(self, 'keys.created', null, {
    name: made.key.name,
    owner: ownerId === self ? null : ownerName(ownerId),
    destructive: body.destructive,
  })
  return made
})
