import { keepRunningOnStrayErrors } from '../utils/process-errors'
import { recordServerError } from '../feedback/errors'

// First of the plugins, so it covers everything the others start.
export default defineNitroPlugin((nitro) => {
  keepRunningOnStrayErrors((msg, err) => {
    console.error(msg, err)
    recordServerError(err)
  })
  // Kept in memory for a report's diagnostics (#409).
  nitro.hooks.hook('error', (err, { event }) => recordServerError(err, event?.path))
})
