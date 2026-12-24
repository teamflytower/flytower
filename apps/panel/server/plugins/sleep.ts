// Sleep when empty (#385): stops a server nobody is on and wakes it when someone joins. Runs
// after the routing plugin (alphabetical), and listens to the log watcher, systemd's states
// and the router's wakes, so nothing is polled.
export default defineNitroPlugin((nitro) => {
  const sleeper = useSleeper()
  // The roster takes each log line in first, so a check after a leave counts the right players.
  useRoster()
  const stopLogs = useLogWatcher().listen((server, e) => sleeper.observe(server, e))
  const stopStatus = useStatus().watch((states) => sleeper.statuses(states))
  followWakes()
  void sleeper.boot().catch((err: Error) => console.error(`[flytower] sleep: ${err.message}`))
  nitro.hooks.hook('close', () => {
    stopLogs()
    stopStatus()
    stopFollowingWakes()
    sleeper.close()
  })
})
