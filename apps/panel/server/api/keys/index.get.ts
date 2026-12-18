import { z } from 'zod'
import { listKeys } from '../../auth/api-keys'

const Query = z.object({ owner: z.coerce.number().int().positive().optional() })

/** Your own API keys, or (with Manage people) another member's or service account's. */
export default defineEventHandler(async (event) => {
  const { owner } = await getValidatedQuery(event, Query.parse)
  const { ownerId } = await requireKeyOwner(event, owner)
  return { keys: listKeys(useDb(), ownerId) }
})
