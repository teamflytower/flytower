// Starts the once-a-minute metrics sampler (after the db plugin, alphabetically), and listens
// to each server's flytower-probe, for the figures and lag alerts.
export default defineNitroPlugin((nitro) => {
  useMetrics().start()
  useLagWatcher()
  syncProbes()
  // Servers made before the probe existed load it from their next start. The agent leaves it
  // off if this release has no probe.
  void (async () => {
    for (const { name } of probedServers()) {
      await agent('server.configure', { name, probe: true }).catch((err: unknown) =>
        console.error(`[flytower] turning on ${name}'s probe failed`, err),
      )
    }
  })()
  nitro.hooks.hook('close', () => useProbes().stop())
})
