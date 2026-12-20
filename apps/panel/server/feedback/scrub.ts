/**
 * Scrubbing for report diagnostics (#409). Everything a report could carry goes through one
 * `Scrubber` on the server before the browser sees it, so the preview a person reads is what
 * would be sent. Names are swapped for numbered stand-ins, the same one each time within a
 * report, so the text still makes sense ("<player-1> joined", "/srv/flytower/servers/server-1").
 * People's account names become `<person-N>`. Each rule has its own test in test/feedback-scrub.test.ts.
 */

export interface ScrubContext {
  /** The panel's own domain and any other names it's reached by. */
  domains?: readonly string[]
  /** Server short names and display names. */
  servers?: readonly { name: string; displayName?: string | null }[]
  /** People with panel accounts, service accounts included, by name. */
  people?: readonly string[]
  /** Players the panel knows, by name and UUID. */
  players?: readonly { name: string; uuid?: string | null }[]
}

/** Matches a stand-in this file wrote, which later rules leave alone. */
const PLACEHOLDER = /<[a-z]+(?:-[a-z0-9]+)*>/g

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Second-level names that are really public suffixes, which never count as the panel's own. */
const SHARED_SUFFIX = /^(?:co|com|org|net|ac|gov|edu|ltd|plc|me)\.[a-z]{2}$/

/** One rule: a pattern and what each match becomes. */
type Rule = [RegExp, string | ((match: string, ...groups: string[]) => string)]

const SECRETS: Rule[] = [
  // Flytower API keys, and anything else with our key prefix.
  [/\bfty_[A-Za-z0-9_-]{10,}/g, '<secret>'],
  // A Discord webhook URL is a credential on its own.
  [/https?:\/\/(?:[\w-]+\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/[\w/-]+/gi, '<secret>'],
  // user:password@ in any URL.
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi, '$1<secret>@'],
  [/\b(Bearer|Bot|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, '$1 <secret>'],
  // S3 access key ids (AWS's format; other providers' keys are caught by key=).
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '<secret>'],
  // key=, token=, secret=, password= and the like, and the same as quoted JSON keys.
  [/\b([\w.-]*(?:key|token|secret|password|passwd))(\s*=\s*["']?)([^\s"'&,;]+)/gi, '$1$2<secret>'],
  [
    /("[\w.-]*(?:key|token|secret|password|passwd)"\s*:\s*")([^"]*)"/gi,
    (_, start: string) => `${start}<secret>"`,
  ],
]

/** systemd's unit names look like addresses (flytower-mc@survival.service) and aren't. */
const UNIT = /\.(?:service|socket|target|timer|mount|slice|scope|path|device)$/i

const EMAIL: Rule = [
  /[\w.+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi,
  (m) => (UNIT.test(m) ? m : '<email>'),
]

const IPV6 =
  /(?<![\w:.])(?:[0-9a-f]{0,4}:){2,7}(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f]{1,4})?(?![\w:])/gi
const IPV4 = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?!\.?\d)/g

function isIpv6(s: string): boolean {
  const colons = s.split(':').length - 1
  if (!/[0-9a-f]/i.test(s)) return s === '::'
  if (s.includes('::')) return /\d/.test(s) || colons >= 7
  return colons === 7 || (colons === 6 && /\d+\.\d+\.\d+\.\d+$/.test(s))
}

const isIpv4 = (s: string) => s.split('.').every((n) => Number(n) <= 255)

/** `/home/matt/...` keeps its shape without the account name. */
const HOME: Rule = [/(?<![\w.-])\/home\/[^/\s:]+/g, '/home/<user>']

const UUID = /\b[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}\b/gi
const undash = (uuid: string) => uuid.replace(/-/g, '').toLowerCase()

/**
 * Scrubs one report. Keep one per report: it numbers players and servers in the order it
 * meets them, so `<player-1>` is the same person in every section.
 */
export class Scrubber {
  private readonly players = new Map<string, number>()
  private readonly servers = new Map<string, number>()
  private readonly people = new Map<string, number>()
  private playerCount = 0
  private serverCount = 0
  private readonly domainRules: Rule[]
  private readonly playerPattern: RegExp | null
  private readonly peoplePatterns: RegExp[]
  private readonly serverPattern: RegExp | null
  /** Player name or UUID, lower case without dashes, to the key it's numbered under. */
  private readonly playerKey = new Map<string, string>()
  /** Server short name or display name, lower case, to its short name. */
  private readonly serverKey = new Map<string, string>()

  constructor(ctx: ScrubContext = {}) {
    this.domainRules = domainRules(ctx.domains ?? [])

    // Every account name goes. Short ones ("Al") match only as written, so they don't take
    // ordinary words with them; longer ones match in any case.
    const people = [...new Set((ctx.people ?? []).map((n) => n.trim()))].filter(Boolean)
    const wordsOf = (names: string[], flags: string) =>
      names.length
        ? new RegExp(
            `(?<![\\p{L}\\p{N}_])(?:${longestFirst(names).map(escape).join('|')})(?![\\p{L}\\p{N}_])`,
            flags,
          )
        : null
    this.peoplePatterns = [
      wordsOf(
        people.filter((n) => n.length >= 3),
        'giu',
      ),
      wordsOf(
        people.filter((n) => n.length < 3),
        'gu',
      ),
    ].filter((p): p is RegExp => !!p)

    for (const p of ctx.players ?? []) {
      if (!/^\w{3,16}$/.test(p.name)) continue
      const key = p.uuid ? undash(p.uuid) : p.name.toLowerCase()
      this.playerKey.set(p.name.toLowerCase(), key)
      if (p.uuid) this.playerKey.set(undash(p.uuid), key)
    }
    const names = [...new Set((ctx.players ?? []).map((p) => p.name))].filter((n) =>
      /^\w{3,16}$/.test(n),
    )
    this.playerPattern = names.length
      ? new RegExp(
          `(?<![A-Za-z0-9_])(?:${longestFirst(names).map(escape).join('|')})(?![A-Za-z0-9_])`,
          'gi',
        )
      : null

    const serverNames: string[] = []
    for (const s of ctx.servers ?? []) {
      this.serverKey.set(s.name.toLowerCase(), s.name)
      serverNames.push(s.name)
      const display = s.displayName?.trim()
      if (display && display.length >= 3) {
        this.serverKey.set(display.toLowerCase(), s.name)
        serverNames.push(display)
      }
    }
    this.serverPattern = serverNames.length
      ? new RegExp(
          `(?<![\\p{L}\\p{N}])(?:${longestFirst(serverNames).map(escape).join('|')})(?![\\p{L}\\p{N}])`,
          'giu',
        )
      : null
  }

  /** `text` with every rule applied, in an order where none undoes another. */
  scrub(text: string): string {
    let out = text
    for (const rule of SECRETS) out = apply(out, rule)
    out = apply(out, EMAIL)
    for (const rule of this.domainRules) out = apply(out, rule)
    out = apply(out, [IPV6, (m) => (isIpv6(m) ? '<ip>' : m)])
    out = apply(out, [IPV4, (m) => (isIpv4(m) ? '<ip>' : m)])
    for (const p of this.peoplePatterns) out = apply(out, [p, (m) => this.person(m)])
    out = apply(out, [UUID, (m) => this.uuid(m)])
    if (this.playerPattern) out = apply(out, [this.playerPattern, (m) => this.player(m)])
    out = apply(out, HOME)
    if (this.serverPattern) out = apply(out, [this.serverPattern, (m) => this.server(m)])
    return out
  }

  private person(m: string): string {
    const key = m.toLowerCase()
    let n = this.people.get(key)
    if (!n) this.people.set(key, (n = this.people.size + 1))
    return `<person-${n}>`
  }

  private uuid(m: string): string {
    const key = this.playerKey.get(undash(m))
    if (!key) return '<uuid>'
    return this.numberPlayer(key)
  }

  private player(m: string): string {
    return this.numberPlayer(this.playerKey.get(m.toLowerCase()) ?? m.toLowerCase())
  }

  private numberPlayer(key: string): string {
    let n = this.players.get(key)
    if (!n) this.players.set(key, (n = ++this.playerCount))
    return `<player-${n}>`
  }

  private server(m: string): string {
    const key = this.serverKey.get(m.toLowerCase()) ?? m.toLowerCase()
    let n = this.servers.get(key)
    if (!n) this.servers.set(key, (n = ++this.serverCount))
    return `server-${n}`
  }
}

/** Scrubs `text` on its own, for a one-off. */
export const scrub = (text: string, ctx?: ScrubContext) => new Scrubber(ctx).scrub(text)

const longestFirst = (xs: string[]) => [...xs].sort((a, b) => b.length - a.length)

/**
 * Each domain, any name under it, and, when the panel sits on a subdomain like
 * panel.example.com, everything else under example.com too: servers' addresses usually share it.
 */
function domainRules(domains: readonly string[]): Rule[] {
  const names = new Set<string>()
  for (const raw of domains) {
    const d = raw.trim().toLowerCase().replace(/\.$/, '').replace(/:\d+$/, '')
    if (!d || !d.includes('.') || /^[\d.]+$/.test(d) || d.includes(':')) continue
    names.add(d)
    const parent = d.split('.').slice(1).join('.')
    if (parent.split('.').length >= 2 && !SHARED_SUFFIX.test(parent)) names.add(parent)
  }
  if (!names.size) return []
  const alt = longestFirst([...names])
    .map(escape)
    .join('|')
  return [
    [
      new RegExp(`(?<![\\w.-])(?:[a-z0-9-]+\\.)*(?:${alt})(?![\\w-]|\\.[a-z0-9])`, 'gi'),
      '<panel-domain>',
    ],
  ]
}

/** Applies one rule to the text between stand-ins, so no rule rewrites another's work. */
function apply(text: string, [pattern, to]: Rule): string {
  let out = ''
  let last = 0
  for (const m of text.matchAll(PLACEHOLDER)) {
    out += replace(text.slice(last, m.index), pattern, to) + m[0]
    last = m.index + m[0].length
  }
  return out + replace(text.slice(last), pattern, to)
}

function replace(text: string, pattern: RegExp, to: Rule[1]): string {
  pattern.lastIndex = 0
  return typeof to === 'string'
    ? text.replace(pattern, to)
    : text.replace(pattern, to as (m: string, ...g: string[]) => string)
}
