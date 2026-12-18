// Every page is prerendered at build time. Page requests reach the Worker first (see
// run_worker_first in wrangler.jsonc) only so it can pick the format: an AI agent that asks for
// `text/markdown` gets the page's Markdown copy, written by modules/site-index, and everyone else
// gets the prerendered HTML, or the prerendered 404 page, straight from the static assets. Nothing
// is rendered (or queried from the docs database) at runtime.
// API routes and the /install.sh redirect are left to their own handlers.
export default defineEventHandler(async (event) => {
  if (import.meta.prerender || import.meta.dev) return
  if (event.path.startsWith('/api/') || event.path === '/install.sh') return
  const assets = (event.context.cloudflare?.env as { ASSETS?: { fetch: typeof fetch } } | undefined)
    ?.ASSETS
  if (!assets) return

  const url = getRequestURL(event)
  if (prefersMarkdown(getRequestHeader(event, 'accept')) && !/\.[a-z0-9]+$/i.test(url.pathname)) {
    const markdown = await assets.fetch(new URL(markdownPath(url.pathname), url))
    if (markdown.ok) {
      return new Response(markdown.body, {
        headers: {
          'content-type': 'text/markdown; charset=utf-8',
          'cache-control': 'public, max-age=3600',
          vary: 'Accept',
          'content-signal': CONTENT_SIGNAL,
          'x-content-type-options': 'nosniff',
        },
      })
    }
  }

  // The HTML (or a redirect, or the 404 page), as the static assets would have served it.
  const page = await assets.fetch(toWebRequest(event))
  const headers = new Headers(page.headers)
  headers.append('vary', 'Accept')
  return new Response(page.body, { status: page.status, statusText: page.statusText, headers })
})
