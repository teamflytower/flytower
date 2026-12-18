// Draws the square logo search engines show (public/logo.png, 512x512). Link preview cards are
// drawn at build time by Nuxt OG Image (app/components/OgImage/Card.takumi.vue).
// Run from apps/site after changing the mark: bun scripts/social-images.ts
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const mark = readFileSync(new URL('../public/flytower-mark.svg', import.meta.url), 'utf8')
  .replace(/<metadata>[\s\S]*?<\/metadata>/, '')
  .replace(/ width="32" height="32"/, ' width="100%" height="100%"')

const style = `
  * { margin: 0; box-sizing: border-box; }
  html, body { overflow: hidden; }
  svg { display: block; }
`

const logo = `<style>${style} body { background: transparent; } .logo { width: 512px; height: 512px; }</style><div class="logo">${mark}</div>`

// The same Chrome the docs screenshots use (scripts/docs-screens.ts); CHROME_PATH picks another.
const view = new Bun.WebView({
  backend: {
    type: 'chrome',
    url: false,
    ...(process.env.CHROME_PATH ? { path: process.env.CHROME_PATH } : {}),
    argv: process.getuid?.() === 0 ? ['--no-sandbox'] : [],
    stderr: 'ignore',
  },
  width: 512,
  height: 512,
})
const source = join(mkdtempSync(join(tmpdir(), 'flytower-social-')), 'logo.html')
writeFileSync(source, `<!doctype html><meta charset="utf-8">${logo}`)
await view.navigate(`file://${source}`)
await view.cdp('Emulation.setDeviceMetricsOverride', {
  width: 512,
  height: 512,
  deviceScaleFactor: 1,
  mobile: false,
})
// The logo keeps its rounded corners see-through.
await view.cdp('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
const shot = await view.cdp<{ data: string }>('Page.captureScreenshot', {
  format: 'png',
  clip: { x: 0, y: 0, width: 512, height: 512, scale: 1 },
})
await Bun.write(new URL('../public/logo.png', import.meta.url), Buffer.from(shot.data, 'base64'))
view.close()
console.log('Wrote public/logo.png')
