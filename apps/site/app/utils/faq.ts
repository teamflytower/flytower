/** A node of Nuxt Content's minimark body: text, or [tag, props, ...children]. */
type MinimarkNode = string | [string, Record<string, unknown>, ...MinimarkNode[]]

/** Tags whose children are separate blocks, so their words must not run together. */
const BLOCKS = new Set(['ul', 'ol', 'blockquote', 'table', 'tbody'])

/**
 * The words in a node. List items are separated by spaces; a table becomes one sentence per
 * row ("Hetzner Cloud CPX22, 4 GB, €19.99 + VAT."), without its header row.
 */
function textOf(node: MinimarkNode): string {
  if (typeof node === 'string') return node
  const [tag, , ...children] = node
  if (tag === 'thead') return ''
  if (tag === 'tr') {
    const cells = children.map((cell) => textOf(cell).trim()).filter(Boolean)
    return cells.length ? `${cells.join(', ')}.` : ''
  }
  return children
    .map(textOf)
    .filter(Boolean)
    .join(BLOCKS.has(tag) ? ' ' : '')
}

/**
 * The questions and answers of a page written as `## Question` headings, each followed by its
 * answer, for a schema.org FAQPage. Answers are plain text.
 */
export function faqEntries(body: { value?: unknown } | undefined) {
  const nodes = (body?.value ?? []) as MinimarkNode[]
  const entries: { question: string; answer: string[] }[] = []
  for (const node of nodes) {
    if (typeof node !== 'string' && node[0] === 'h2')
      entries.push({ question: textOf(node), answer: [] })
    else if (entries.length) entries.at(-1)!.answer.push(textOf(node).replace(/\s+/g, ' ').trim())
  }
  return entries
    .map((e) => ({ question: e.question.trim(), answer: e.answer.filter(Boolean).join('\n\n') }))
    .filter((e) => e.question && e.answer)
}
