/**
 * After an unexpected failure, a toast says so and offers to report it (#411). Only for errors
 * nothing else handled: a Vue error, an uncaught exception or an unhandled promise rejection.
 * At most one a minute, so a broken page doesn't bury the screen.
 */
export default defineNuxtPlugin((nuxtApp) => {
  let last = 0

  function offer(err: unknown) {
    const message = describeError(err)
    if (!message || Date.now() - last < 60_000) return
    last = Date.now()
    void nuxtApp.runWithContext(() => {
      const reporting = useReporting()
      if (!reporting.visible.value) return
      const report = useReportForm()
      useToast().add({
        title: 'Something went wrong',
        description: message,
        color: 'error',
        icon: 'i-lucide-octagon-alert',
        duration: 10_000,
        actions: [
          {
            label: 'Report this',
            icon: 'i-lucide-message-square-warning',
            color: 'neutral',
            variant: 'outline',
            onClick: () =>
              report.open({
                kind: 'bug',
                title: `Error: ${message.slice(0, 80)}`,
                text: `I saw this error: ${message}\n\nWhat I was doing: `,
              }),
          },
        ],
      })
    })
  }

  nuxtApp.hook('vue:error', (err) => offer(err))
  window.addEventListener('error', (e) => offer(e.error ?? e.message))
  window.addEventListener('unhandledrejection', (e) => offer(e.reason))
})
