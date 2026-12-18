import TurndownService from 'turndown'
import { gfm } from 'turndown-plugin-gfm'

/** What a prerendered page says about itself, read from its head. */
export interface PageInfo {
  title: string
  description: string
  url: string
}

const decode = (text: string) =>
  text
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')

/** The page's title (without " · Flytower"), description and canonical address. */
export function pageInfo(html: string, siteName: string): PageInfo | undefined {
  const url = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1]
  const title = html.match(/<title>([^<]*)<\/title>/)?.[1]
  if (!url || !title) return undefined
  return {
    title: decode(title).replace(` · ${siteName}`, ''),
    description: decode(html.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? ''),
    url,
  }
}

/**
 * The page's own content as Markdown, for AI agents that ask for it: the <main> element without
 * navigation, the table of contents, the ad slot, buttons and images that only decorate. Links
 * and images become absolute addresses, so the text still works when it's read elsewhere.
 */
export function pageMarkdown(html: string, info: PageInfo) {
  const main = html.match(/<main[^>]*>([\s\S]*)<\/main>/)?.[1] ?? ''
  const turndown = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '*',
  })
  turndown.use(gfm)
  const skipped = new Set([
    'aside',
    'nav',
    'button',
    'svg',
    'script',
    'style',
    'form',
    'template',
    'iframe',
  ])
  turndown.remove((node) => skipped.has(node.nodeName.toLowerCase()))
  const absolute = (href: string) => {
    try {
      return new URL(href, info.url).href
    } catch {
      return href
    }
  }
  // Turndown pads list markers to four characters ("-   item"); one space reads better, with
  // following lines indented to match.
  turndown.addRule('listItems', {
    filter: 'li',
    replacement: (content, node) => {
      const parent = node.parentNode as HTMLElement | null
      let marker = '-'
      if (parent?.nodeName === 'OL') {
        const start = Number(parent.getAttribute('start') ?? 1)
        marker = `${start + Array.prototype.indexOf.call(parent.children, node)}.`
      }
      const indent = ' '.repeat(marker.length + 1)
      const text = content
        .replace(/^\n+/, '')
        .replace(/\n+$/, '\n')
        .replace(/\n(?=.)/g, `\n${indent}`)
      return `${marker} ${text}${node.nextSibling && !text.endsWith('\n') ? '\n' : ''}`
    },
  })
  turndown.addRule('codeBlocks', {
    filter: 'pre',
    replacement: (_content, node) => {
      const pre = node as HTMLElement
      const language = pre.getAttribute('class')?.match(/\blanguage-(\w+)/)?.[1] ?? ''
      const code = (pre.textContent ?? '').replace(/\n+$/, '')
      return `\n\n\`\`\`${language}\n${code}\n\`\`\`\n\n`
    },
  })
  turndown.addRule('absoluteLinks', {
    filter: (node) => node.nodeName === 'A' && !!node.getAttribute('href'),
    replacement: (content, node) => {
      // A card link wraps a heading and a paragraph; keep it on one line, as its own paragraph.
      const block = /\n/.test(content.trim())
      const text = content.trim().replace(/\s+/g, ' ')
      if (!text) return ''
      // A heading's own anchor link is only there to copy the address.
      if (/^H[1-6]$/.test(node.parentNode?.nodeName ?? '')) return text
      const link = `[${text}](${absolute((node as HTMLElement).getAttribute('href')!)})`
      return block ? `\n\n${link}\n\n` : link
    },
  })
  turndown.addRule('images', {
    filter: 'img',
    replacement: (_content, node) => {
      const img = node as HTMLImageElement
      const alt = img.getAttribute('alt')?.trim()
      // An image with no description is decoration.
      return alt ? `![${alt}](${absolute(img.getAttribute('src') ?? '')})` : ''
    },
  })
  const body = turndown
    .turndown(main)
    // Blank lines collapse outside code blocks only; the odd-numbered parts are inside fences.
    .split(/(^ *```[^\n]*\n[\s\S]*?\n *```$)/m)
    .map((part, i) => (i % 2 ? part : part.replace(/\n{3,}/g, '\n\n')))
    .join('')
    .trim()
  const yaml = (value: string) => JSON.stringify(value)
  return `---\ntitle: ${yaml(info.title)}\ndescription: ${yaml(info.description)}\nurl: ${info.url}\n---\n\n${body}\n`
}
