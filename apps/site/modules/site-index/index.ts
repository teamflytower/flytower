import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { defineNuxtModule } from 'nuxt/kit'
import { markdownPath } from '../../server/utils/markdown-negotiation'
import { pageInfo, pageMarkdown, type PageInfo } from './markdown'

/**
 * Indexes the pages the build prerenders, so a new page is listed without anyone remembering to
 * add it: sitemap.xml for search engines, and for AI agents a Markdown copy of each page (served
 * to requests that ask for text/markdown, see server/middleware/pages.ts) and llms.txt listing
 * them. A page is left out when it asks not to be indexed or names another page as its
 * canonical address (the docs home at /docs/readme, for example).
 */
export default defineNuxtModule({
  meta: { name: 'flytower-site-index' },
  setup(_options, nuxt) {
    // The same address as app.config.ts's site.url.
    const siteUrl = 'https://flytower.dev'
    nuxt.hook('nitro:init', (nitro) => {
      const pages = new Map<string, PageInfo>()
      nitro.hooks.hook('prerender:route', async (route) => {
        if (route.error || !route.fileName?.endsWith('.html') || typeof route.contents !== 'string')
          return
        const html = route.contents
        if (/<meta name="robots" content="[^"]*noindex/.test(html)) return
        const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1]
        if (!canonical?.startsWith(siteUrl)) return
        if (canonical !== new URL(route.route.replace(/(.)\/$/, '$1'), siteUrl).href) return
        const info = pageInfo(html, 'Flytower')
        if (!info) return
        pages.set(canonical, info)
        const file = join(nitro.options.output.publicDir, markdownPath(new URL(canonical).pathname))
        await mkdir(dirname(file), { recursive: true })
        await writeFile(file, pageMarkdown(html, info))
      })
      nitro.hooks.hook('prerender:done', async () => {
        const urls = [...pages.keys()].sort()
        const entries = urls.map((url) => `  <url><loc>${url}</loc></url>`).join('\n')
        const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`
        await writeFile(join(nitro.options.output.publicDir, 'sitemap.xml'), xml)
        nitro.logger.success(`Wrote sitemap.xml with ${urls.length} pages`)

        // llms.txt (https://llmstxt.org): what the site is, then every page's Markdown copy.
        const section = (heading: string, match: (url: string) => boolean) => {
          const lines = urls
            .filter(match)
            .map((url) => pages.get(url)!)
            .map(
              (page) =>
                `- [${page.title}](${siteUrl}${markdownPath(new URL(page.url).pathname)})${page.description ? `: ${page.description}` : ''}`,
            )
          return lines.length ? `## ${heading}\n\n${lines.join('\n')}\n` : ''
        }
        const isDocs = (url: string) => url.startsWith(`${siteUrl}/docs`)
        const isLegal = (url: string) => url.startsWith(`${siteUrl}/legal/`)
        const llms = [
          '# Flytower\n',
          `> ${pages.get(`${siteUrl}/`)?.description ?? ''}\n`,
          'Flytower is free software under the AGPL-3.0. Source: https://github.com/teamflytower/flytower. Every page below is also served as Markdown to requests that send `Accept: text/markdown`.\n',
          section('Docs', isDocs),
          section('Site', (url) => !isDocs(url) && !isLegal(url)),
          section('Optional', isLegal),
        ]
          .filter(Boolean)
          .join('\n')
        await writeFile(join(nitro.options.output.publicDir, 'llms.txt'), llms)
      })
    })
  },
})
