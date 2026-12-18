import { z } from 'zod'
import { keyById, revokeKey } from '../../auth/api-keys'

const Params = z.object({ id: z.coerce.number().int().positive() })

/** Revokes a key at once. No passkey needed: taking access away should be quick. */
export default defineEventHandler(async (event) => {
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const db = useDb()
  const key = keyById(db, id)
  // Another member's key needs Manage people.
  const { self, ownerId } = await requireKeyOwner(event, key?.userId)
  if (!key) throw createError({ statusCode: 404, statusMessage: 'No such key.' })
  peopleCall(() => revokeKey(db, id))
  audit(self, 'keys.revoked', null, {
    name: key.name,
    owner: ownerId === self ? null : ownerName(ownerId),
  })
  return { ok: true }
})
