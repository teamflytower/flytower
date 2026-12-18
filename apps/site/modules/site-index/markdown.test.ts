import { describe, expect, test } from 'bun:test'
import { markdownPath } from '../../server/utils/markdown-negotiation'
import { pageInfo, pageMarkdown, type PageInfo } from './markdown'

const info: PageInfo = {
  title: 'Installing "Flytower"',
  description: 'How to install it.',
  url: 'https://flytower.dev/docs/install',
}
/** The Markdown of a page whose <main> holds `html`, without its front matter. */
const body = (html: string) =>
  pageMarkdown(`<html><body><header>Site</header><main>${html}</main></body></html>`, info)
    .split('---\n')
    .slice(2)
    .join('---\n')
    .trim()

describe('markdownPath', () => {
  test('puts the copy next to the page', () => {
    expect(markdownPath('/')).toBe('/index.md')
    expect(markdownPath('/docs')).toBe('/docs.md')
    expect(markdownPath('/docs/install/')).toBe('/docs/install.md')
  })
})

describe('pageInfo', () => {
  test('reads the title without the site name, the description and the canonical address', () => {
    const html =
      '<head><title>Backups &amp; restores · Flytower</title>' +
      '<meta name="description" content="Keep &quot;safe&quot; copies.">' +
      '<link rel="canonical" href="https://flytower.dev/docs/backups"></head>'
    expect(pageInfo(html, 'Flytower')).toEqual({
      title: 'Backups & restores',
      description: 'Keep "safe" copies.',
      url: 'https://flytower.dev/docs/backups',
    })
  })

  test('needs a title and a canonical address', () => {
    expect(pageInfo('<title>Nothing</title>', 'Flytower')).toBeUndefined()
  })
})

describe('pageMarkdown', () => {
  test('starts with front matter, quoted', () => {
    expect(pageMarkdown('<main><p>Hi</p></main>', info)).toStartWith(
      '---\ntitle: "Installing \\"Flytower\\""\ndescription: "How to install it."\nurl: https://flytower.dev/docs/install\n---\n\nHi\n',
    )
  })

  test('keeps only the content of <main>, without navigation, asides and buttons', () => {
    expect(
      body('<nav><a href="/docs">Docs</a></nav><aside>Ad</aside><button>Copy</button><p>Text</p>'),
    ).toBe('Text')
  })

  test("drops a heading's own anchor link", () => {
    expect(body('<h2 id="a"><a href="#a">Option A</a></h2>')).toBe('## Option A')
  })

  test('makes links and images absolute, and drops images without a description', () => {
    expect(
      body(
        '<p><a href="/docs/map">Web map</a> <img src="/screens/map.webp" alt="The map"> <img src="/deco.svg" alt=""></p>',
      ),
    ).toBe(
      '[Web map](https://flytower.dev/docs/map) ![The map](https://flytower.dev/screens/map.webp)',
    )
  })

  test('puts a card link on one line of its own', () => {
    expect(body('<a href="/docs/map"><p>Web map</p><p>A live map.</p></a>')).toBe(
      '[Web map A live map.](https://flytower.dev/docs/map)',
    )
  })

  test('keeps code blocks exactly, with their language', () => {
    const code = 'runcmd:\n  -   aligned\n1.  not a list\n\n\n\nend'
    expect(body(`<pre class="shiki language-yaml"><!--[--><code>${code}</code></pre>`)).toBe(
      '```yaml\n' + code + '\n```',
    )
  })

  test('writes lists with one space after the marker, and tables', () => {
    expect(
      body(
        '<ul><li>One</li><li><p>Two</p><ul><li>Nested</li></ul></li></ul><ol start="3"><li>Three</li><li>Four</li></ol>',
      ),
    ).toBe('- One\n- Two\n\n  - Nested\n\n3. Three\n4. Four')
    expect(
      body(
        '<table><thead><tr><th>Plan</th><th>Price</th></tr></thead><tbody><tr><td>Small</td><td>€4</td></tr></tbody></table>',
      ),
    ).toBe('| Plan | Price |\n| --- | --- |\n| Small | €4 |')
  })
})
