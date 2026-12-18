import { z } from 'zod'

const Query = z.object({ check: z.stringbool().default(false) })

/** Experiments: whether it's on, what's running, and the pull requests and nightly on offer. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.updates')
  const { check } = await getValidatedQuery(event, Query.parse)
  return experimentsStatus(check)
})
