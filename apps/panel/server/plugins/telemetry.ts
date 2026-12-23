import { onServerError } from '../feedback/errors'
import { shortStack } from '../telemetry/service'

// Opt-in telemetry (#412): nothing is sent unless the Owner switched it on. The usage summary
// goes once a day (checked hourly, at a minute picked per process so panels don't all send at
// once) and once at start after an update; errors are passed on as they're kept.
export default defineNitroPlugin((nitro) => {
  const telemetry = useTelemetry()
  onServerError((err, route) => {
    const e = err instanceof Error ? err : new Error(String(err))
    telemetry.record({
      source: 'panel',
      type: (e.name || 'Error').replace(/[^A-Za-z0-9._+-]/g, '').slice(0, 100) || 'Error',
      message: e.message || e.name || 'Error',
      stack: shortStack(e.stack),
      route: route ?? '',
    })
  })
  const minute = Math.floor(Math.random() * 60)
  const run = () =>
    telemetry.tick().catch((err) => console.error('[flytower] telemetry send failed', err))
  // A minute after start, so a restart loop never sends more than the first time.
  const startTimer = setTimeout(() => {
    telemetry.start().catch((err) => console.error('[flytower] telemetry send failed', err))
  }, 60_000)
  startTimer.unref()
  const cron = Bun.cron(`${minute} * * * *`, run)
  cron.unref()
  nitro.hooks.hook('close', () => {
    clearTimeout(startTimer)
    cron.stop()
  })
})
