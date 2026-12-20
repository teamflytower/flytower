import type { Ref } from 'vue'

declare global {
  interface Window {
    turnstile?: {
      render(el: HTMLElement, options: Record<string, unknown>): string
      reset(id: string): void
    }
  }
}

/**
 * Cloudflare Turnstile for a sign-up form. The script only loads once someone starts to sign up
 * (call `load()` on focus), so most visitors never fetch it. `onToken` runs when a check passes,
 * so a form waiting on a tick can send itself.
 */
export function useTurnstile(widget: Ref<HTMLElement | null | undefined>, onToken: () => void) {
  const config = useRuntimeConfig().public
  // Cloudflare's always-pass test key in dev, so forms work on localhost.
  const siteKey = import.meta.dev ? '1x00000000000000000000AA' : config.turnstileSiteKey
  const token = ref('')
  let widgetId = ''
  let loading: Promise<void> | undefined

  function load() {
    if (loading) return loading
    loading = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script')
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
      script.async = true
      script.onload = () => resolve()
      script.onerror = () => reject(new Error('turnstile'))
      document.head.append(script)
    }).then(() => {
      if (!widget.value || !window.turnstile) return
      widgetId = window.turnstile.render(widget.value, {
        sitekey: siteKey,
        appearance: 'interaction-only',
        callback: (t: string) => {
          token.value = t
          onToken()
        },
        'expired-callback': () => (token.value = ''),
      })
    })
    loading.catch(() => {
      loading = undefined
    })
    return loading
  }

  /** Waits up to `ms` for the invisible check, which usually passes within a second or two. */
  async function tokenWithin(ms: number) {
    await load()?.catch(() => {})
    if (token.value) return token.value
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, ms)
      const stop = watch(token, (t) => t && done())
      function done() {
        clearTimeout(timer)
        stop()
        resolve()
      }
    })
    return token.value
  }

  function reset() {
    token.value = ''
    if (widgetId) window.turnstile?.reset(widgetId)
  }

  return { token, load, tokenWithin, reset }
}
