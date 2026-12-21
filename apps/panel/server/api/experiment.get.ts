import { can } from '../../shared/permissions'

/**
 * The test build running, for the banner every signed-in person sees, and whether they may go
 * back from it.
 */
export default defineEventHandler(async (event) => {
  const { access } = await requireSignedIn(event)
  const running = await runningExperiment()
  const canLeave = !!running && can(access, 'system.updates')
  return { running, canLeave }
})
