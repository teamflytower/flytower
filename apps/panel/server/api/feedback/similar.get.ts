import { z } from 'zod'

const Query = z.object({ q: z.string().max(300) })

/**
 * Open issues on GitHub that look like what someone's typing (#410), so they can add to one
 * instead of filing it again. Cached for ten minutes per search.
 */
export default defineEventHandler(async (event) => {
  await requireSignedIn(event)
  const { q } = await getValidatedQuery(event, Query.parse)
  if (!reportsOffered()) return { issues: [] }
  const { repo } = reportTargets()
  const similar = useSimilarIssues()
  if (!similar.cached(repo, q)) {
    // GitHub allows ten searches a minute without a token, for the whole machine.
    try {
      limitAll('feedback-similar', 10, 60_000)
    } catch {
      return { issues: [] }
    }
  }
  return { issues: await similar.find(repo, q) }
})
