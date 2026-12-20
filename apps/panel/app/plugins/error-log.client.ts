import { recordError } from '~/utils/error-log'

/** Fills the in-memory list of recent errors a report can include (#409). */
export default defineNuxtPlugin((nuxtApp) => {
  const route = () => window.location.pathname
  const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

  nuxtApp.hook('vue:error', (err) => recordError({ message: message(err), route: route() }))
  window.addEventListener('error', (e) =>
    recordError({ message: e.message || message(e.error), route: route() }),
  )
  window.addEventListener('unhandledrejection', (e) =>
    recordError({ message: message(e.reason), route: route() }),
  )

  // Requests that failed on the server's side (5xx) or never got an answer. A 4xx is the panel
  // saying no, which the page already shows.
  globalThis.$fetch = $fetch.create({
    onRequestError({ request, error }) {
      recordError({ message: `${requestPath(request)}: ${error.message}`, route: route() })
    },
    onResponseError({ request, response }) {
      if (response.status < 500) return
      const text = response._data as { statusMessage?: string; message?: string } | undefined
      recordError({
        message: `${requestPath(request)}: ${text?.statusMessage || text?.message || response.statusText}`,
        route: route(),
        status: response.status,
      })
    },
  }) as typeof $fetch
})

function requestPath(r: RequestInfo | URL): string {
  const url = typeof r === 'string' ? r : r instanceof URL ? r.href : r.url
  return url.split('?')[0]!
}
