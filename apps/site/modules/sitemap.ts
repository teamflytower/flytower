import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defineNuxtModule } from 'nuxt/kit'

/**
 * Writes sitemap.xml from the pages the build prerenders, so a new page is listed without
 * anyone remembering to add it. A page is left out when it asks not to be indexed or names
 * another page as its canonical address (the docs home at /docs/readme, for example).
 */
export default defineNuxtModule({
  meta: { name: 'flytower-sitemap' },
  setup(_options, nuxt) {
    // The same address as app.config.ts's site.url.
    const siteUrl = 'https://flytower.dev'
    nuxt.hook('nitro:init', (nitro) => {
      const urls = new Set<string>()
      nitro.hooks.hook('prerender:route', (route) => {
        if (route.error || !route.fileName?.endsWith('.html') || typeof route.contents !== 'string')
          return
        const html = route.contents
        if (/<meta name="robots" content="[^"]*noindex/.test(html)) return
        const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1]
        if (!canonical?.startsWith(siteUrl)) return
        if (canonical !== new URL(route.route.replace(/(.)\/$/, '$1'), siteUrl).href) return
        urls.add(canonical)
      })
      nitro.hooks.hook('prerender:done', async () => {
        const entries = [...urls]
          .sort()
          .map((url) => `  <url><loc>${url}</loc></url>`)
          .join('\n')
        const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`
        await writeFile(join(nitro.options.output.publicDir, 'sitemap.xml'), xml)
        nitro.logger.success(`Wrote sitemap.xml with ${urls.size} pages`)
      })
    })
  },
})
