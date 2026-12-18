// Draws the site's link preview card (public/og.png, 1200x630) and the square logo search
// engines show (public/logo.png, 512x512) with the brand's fonts and colours.
// Run from apps/site after changing the headline or the mark: bun scripts/social-images.ts
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const font = (pkg: string, file: string) =>
  `data:font/woff2;base64,${readFileSync(Bun.resolveSync(`${pkg}/files/${file}`, import.meta.dir)).toString('base64')}`
const display = font(
  '@fontsource-variable/big-shoulders-display',
  'big-shoulders-display-latin-wght-normal.woff2',
)
const sans = font('@fontsource-variable/ibm-plex-sans', 'ibm-plex-sans-latin-wght-normal.woff2')
const mark = readFileSync(new URL('../public/flytower-mark.svg', import.meta.url), 'utf8')
  .replace(/<metadata>[\s\S]*?<\/metadata>/, '')
  .replace(/ width="32" height="32"/, ' width="100%" height="100%"')
const screen = `data:image/webp;base64,${readFileSync(new URL('../public/home/servers-dark.webp', import.meta.url)).toString('base64')}`

const style = `
  @font-face { font-family: Display; src: url(${display}); font-weight: 100 900; }
  @font-face { font-family: Sans; src: url(${sans}); font-weight: 100 700; }
  * { margin: 0; box-sizing: border-box; }
  html, body { overflow: hidden; }
  body { background: #10151f; color: #e9edf3; font-family: Sans; }
  svg { display: block; }
`

const card = `<style>${style}
  .card { position: relative; width: 1200px; height: 630px; overflow: hidden; padding: 64px 72px;
    background: radial-gradient(ellipse 60% 75% at 90% 0%, rgb(242 169 59 / 0.16), transparent 70%), #10151f; }
  .brand { display: flex; align-items: center; gap: 18px; }
  .brand .mark { width: 60px; height: 60px; }
  .brand span { font-family: Display; font-weight: 700; font-size: 44px; letter-spacing: 0.02em; text-transform: uppercase; }
  h1 { margin-top: 48px; width: 600px; font-family: Display; font-weight: 800; font-size: 92px; line-height: 0.92; text-transform: uppercase; }
  h1 em { font-style: normal; color: #f2a93b; }
  p { margin-top: 24px; width: 560px; font-size: 24px; line-height: 1.4; color: #aeb9cb; }
  .url { position: absolute; left: 72px; bottom: 52px; font-size: 24px; font-weight: 600; color: #f2a93b; }
  img { position: absolute; left: 720px; top: 110px; width: 760px; border: 1px solid #3e4a61; border-radius: 12px;
    box-shadow: 0 30px 80px rgb(0 0 0 / 0.6); }
</style>
<div class="card">
  <div class="brand"><div class="mark">${mark}</div><span>Flytower</span></div>
  <h1>A <em>new kind</em> of Minecraft panel</h1>
  <p>Free and self-hosted. Run vanilla, Fabric and Paper servers on your own VPS, from the browser.</p>
  <div class="url">flytower.dev</div>
  <img src="${screen}" alt="">
</div>`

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
  width: 1200,
  height: 630,
})
const dir = mkdtempSync(join(tmpdir(), 'flytower-social-'))
for (const [file, html, width, height] of [
  ['og.png', card, 1200, 630],
  ['logo.png', logo, 512, 512],
] as const) {
  const source = join(dir, `${file}.html`)
  writeFileSync(source, `<!doctype html><meta charset="utf-8">${html}`)
  await view.navigate(`file://${source}`)
  await view.cdp('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  })
  // The logo keeps its rounded corners see-through.
  await view.cdp('Emulation.setDefaultBackgroundColorOverride', {
    color: file === 'logo.png' ? { r: 0, g: 0, b: 0, a: 0 } : { r: 16, g: 21, b: 31, a: 1 },
  })
  await view.evaluate('document.fonts.ready.then(() => true)')
  const shot = await view.cdp<{ data: string }>('Page.captureScreenshot', {
    format: 'png',
    clip: { x: 0, y: 0, width, height, scale: 1 },
  })
  await Bun.write(new URL(`../public/${file}`, import.meta.url), Buffer.from(shot.data, 'base64'))
}
view.close()
console.log('Wrote public/og.png and public/logo.png')
