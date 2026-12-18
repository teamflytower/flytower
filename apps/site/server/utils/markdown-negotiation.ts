/** The q-value the Accept header gives `type`, or 0 when it doesn't list it. */
function quality(accept: string, type: string) {
  for (const part of accept.split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';')
    if (name?.trim() !== type) continue
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='))
    return q ? Number(q.slice(2)) || 0 : 1
  }
  return 0
}

/**
 * Whether a request asks for Markdown before HTML, as AI agents do with `Accept: text/markdown`.
 * Browsers send `text/html` (or `*` `/` `*`) and get HTML; `text/markdown, text/html;q=0.9`
 * gets Markdown.
 */
export function prefersMarkdown(accept: string | null | undefined) {
  if (!accept) return false
  const markdown = quality(accept, 'text/markdown')
  return markdown > 0 && markdown >= quality(accept, 'text/html')
}

/** The site's stated preferences for AI use of its pages (https://contentsignals.org). */
export const CONTENT_SIGNAL = 'search=yes, ai-input=yes, ai-train=no'

/** Where a page's Markdown copy is served: /docs/install.md, and /index.md for the home page. */
export function markdownPath(pathname: string) {
  const path = pathname.replace(/\/$/, '')
  return path ? `${path}.md` : '/index.md'
}
