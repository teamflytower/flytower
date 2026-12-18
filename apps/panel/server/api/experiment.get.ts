import { can } from '../../shared/permissions'
import { getSetting } from '../settings'
import { updateChannel } from '../updates'

/**
 * The test build running, for the banner every signed-in person sees, whether they may go back
 * from it, and to which channel.
 */
export default defineEventHandler(async (event) => {
  const { access } = await requireSignedIn(event)
  const running = await runningExperiment()
  const canLeave = !!running && can(access, 'system.updates')
  const channel = canLeave
    ? updateChannel(getSetting(useDb(), 'update.channel'), running!.version).channel
    : null
  return { running, canLeave, channel }
})
