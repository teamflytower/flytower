import { z } from 'zod'
import { getSetting } from '../../../settings'
import { updateChannel } from '../../../updates'

const Query = z.object({ check: z.stringbool().default(false) })

/**
 * What's running, what's installed, what's newer on the chosen channel (or, on a nightly, the
 * newest nightly), and how the last update went.
 */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.updates')
  const { check } = await getValidatedQuery(event, Query.parse)
  const { status, current, experiment } = await updateStatus()
  const { channel, retired } = updateChannel(getSetting(useDb(), 'update.channel'), current)
  let latest = null
  let checkError: string | null = null
  try {
    latest = await offeredUpdate(current, experiment, channel, check)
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
    channel,
    /** Still on the Native channel, which ended in 1.5.0: say so until someone chooses again. */
    nativeRetired: retired,
    installed: status?.releases ?? [],
    last: status?.last ?? null,
    latest,
    /** The test build running (a pull request's or a nightly), if one is. */
    experiment,
    experimentsEnabled: experimentsEnabled(),
    checkError,
  }
})
