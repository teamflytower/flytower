import { join } from 'node:path'
import { CrashMonitor } from '../crashes/monitor'

let monitor: CrashMonitor | undefined

/** The one crash monitor for this process. */
export function useCrashes(): CrashMonitor {
  monitor ??= new CrashMonitor({
    db: useDb(),
    serverDir: (name) => join(useRuntimeConfig().serversDir, name),
    notify: useNotify(),
    start: async (server) => void (await agent('service.start', { server })),
    logTail: (server) => useLogStreams().recent(server),
    onCrash: (server) => {
      useConsole().forget(server)
      useLogWatcher().crashed(server)
      void useSessions().crashed(server)
    },
    restart: async (server) => {
      useConsole().forget(server)
      // The not-responding alert already said it's being restarted; "Server restarted" follows.
      useLogWatcher().restartPressed(server, false)
      try {
        await agent('service.restart', { server }, { timeoutMs: 150_000 })
      } catch (err) {
        useLogWatcher().restartFailed(server)
        throw err
      }
    },
  })
  return monitor
}
