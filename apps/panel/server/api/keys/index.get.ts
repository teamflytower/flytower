import { z } from 'zod'
import { keyChoices, listKeys } from '../../auth/api-keys'

const Query = z.object({ owner: z.coerce.number().int().positive().optional() })

/**
 * Your own API keys, or (with Manage people) another member's or service account's, and what
 * a new key for them could be given.
 */
export default defineEventHandler(async (event) => {
  const { owner } = await getValidatedQuery(event, Query.parse)
  const { ownerId } = await requireKeyOwner(event, owner)
  const db = useDb()
  return { keys: listKeys(db, ownerId), choices: keyChoices(db, ownerId) }
})
