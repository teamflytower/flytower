import { CONNECT_KIND } from '../backups/offsite'
import { backupTargetKinds } from '../backups/targets'
import { connectStore } from '../connect/store'

// Flytower Connect: if this panel is linked, open its session. Runs after db.
export default defineNitroPlugin((nitro) => {
  if (!backupTargetKinds.has(CONNECT_KIND)) {
    // One store for the process, so read keys are reused until they run out.
    const store = connectStore(() => useConnect().linkedClient())
    backupTargetKinds.register({ id: CONNECT_KIND, open: () => store })
  }
  void useConnect()
    .start()
    .catch((err) => console.error('[flytower] Connect session failed to start', err))
  nitro.hooks.hook('close', () => useConnect().stop())
})
