import { z } from 'zod'
import { releasedAt } from '../../../updates'

const Query = z.object({ check: z.stringbool().default(false) })

/**
 * What's running and when it was released, what's installed, what's newer (or, on a nightly,
 * the newest nightly), and how the last update went.
 */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.updates')
  const { check } = await getValidatedQuery(event, Query.parse)
  const { status, current, experiment } = await updateStatus()
  let latest = null
  let released: string | null = null
  let checkError: string | null = null
  try {
    latest = await offeredUpdate(current, experiment, check)
    released = await releasedAt(current)
    // Keep the System badge in step with what this page shows.
    useUpdates().store('flytower', '*', {
      current,
      latest: latest && {
        version: latest.version,
        prerelease: latest.prerelease,
        url: latest.url,
      },
    })
  } catch (err) {
    checkError = `Couldn't check for updates: ${(err as Error).message}`
  }
  return {
    current,
    /** When the running version was released; null for a test build. */
    releasedAt: released,
    installed: status?.releases ?? [],
    last: status?.last ?? null,
    latest,
    /** The test build running (a pull request's or a nightly), if one is. */
    experiment,
    experimentsEnabled: experimentsEnabled(),
    checkError,
  }
})
