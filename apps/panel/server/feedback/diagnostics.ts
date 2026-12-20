/**
 * What a report can carry, as plain text sections (#409). Built fresh when the report form
 * opens, scrubbed here on the server, and never stored. The person sees each section, can
 * switch it off or edit it, and nothing leaves the panel unless they send it.
 */
import type { ContentItem } from '../../shared/spec'
import type { RecentError } from './errors'
import type { Scrubber } from './scrub'

export type SectionId = 'about' | 'page' | 'errors' | 'server' | 'content' | 'logs'

export interface DiagnosticsSection {
  id: SectionId
  title: string
  /** Whether the form includes it until the person says otherwise. */
  defaultOn: boolean
  text: string
}

export interface Diagnostics {
  sections: DiagnosticsSection[]
  /** ISO time the sections were gathered and scrubbed. */
  scrubbedAt: string
}

export interface DiagnosticsInput {
  kind?: 'bug' | 'idea'
  about: {
    version: string
    channel: string
    agent: { kind: string; version: string } | null
    os: string | null
    kernel: string
    arch: string
    cpus: number
    memoryMb: number
    bun: string
  }
  page: { route?: string; userAgent?: string; screen?: string; theme?: 'light' | 'dark' }
  errors: { browser: RecentError[]; server: RecentError[] }
  /** The server the report is about, if it came from a server's page they can see. */
  server: {
    loader: string
    mcVersion: string
    loaderVersion: string | null
    javaMajor: number
    memoryMb: number
    content: ContentItem[]
  } | null
  logs: { lines: string[] } | { error: string }
}

export const SECTION_TITLES: Record<SectionId, string> = {
  about: 'About Flytower',
  page: 'This page',
  errors: 'Recent panel errors',
  server: 'This server',
  content: 'Content list',
  logs: 'Panel and agent log',
}

const lines = (rows: [string, string | null | undefined][]) =>
  rows
    .filter((r): r is [string, string] => !!r[1])
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n')

const LOADER_NAMES: Record<string, string> = {
  vanilla: 'Vanilla',
  fabric: 'Fabric',
  paper: 'Paper',
}

/** Every section, in the form's order, scrubbed with one `Scrubber` so names match across them. */
export function buildDiagnostics(
  input: DiagnosticsInput,
  scrubber: Scrubber,
  now = new Date(),
): Diagnostics {
  const s = input.server
  const sections: Omit<DiagnosticsSection, 'title'>[] = [
    { id: 'about', defaultOn: true, text: about(input.about) },
    { id: 'page', defaultOn: true, text: page(input.page) },
    {
      id: 'errors',
      defaultOn: input.kind !== 'idea' && hasErrors(input.errors),
      text: errors(input.errors),
    },
    {
      id: 'server',
      defaultOn: !!s,
      text: s
        ? lines([
            ['Type', LOADER_NAMES[s.loader] ?? s.loader],
            ['Minecraft', s.mcVersion],
            ['Loader version', s.loader === 'vanilla' ? null : (s.loaderVersion ?? 'newest')],
            ['Java', String(s.javaMajor)],
            ['Memory', `${s.memoryMb} MB`],
          ])
        : 'Not reported from a server’s page.',
    },
    {
      id: 'content',
      defaultOn: false,
      text: s
        ? s.content.length
          ? s.content.map(contentLine).join('\n')
          : 'No mods, plugins or datapacks.'
        : 'Not reported from a server’s page.',
    },
    {
      id: 'logs',
      defaultOn: false,
      text:
        'error' in input.logs
          ? input.logs.error
          : input.logs.lines.length
            ? input.logs.lines.join('\n')
            : 'Nothing in the journal yet.',
    },
  ]
  return {
    sections: sections.map((x) => ({
      ...x,
      title: SECTION_TITLES[x.id],
      text: scrubber.scrub(x.text),
    })),
    scrubbedAt: now.toISOString(),
  }
}

function about(a: DiagnosticsInput['about']): string {
  return lines([
    ['Flytower', a.version],
    ['Update channel', a.channel],
    ['Agent', a.agent ? `${a.agent.version} (${a.agent.kind})` : 'not reachable'],
    ['Bun', a.bun],
    ['OS', a.os],
    ['Kernel', a.kernel],
    ['CPU', `${a.arch}, ${a.cpus} ${a.cpus === 1 ? 'core' : 'cores'}`],
    ['Memory', `${Math.round(a.memoryMb / 1024)} GB`],
  ])
}

function page(p: DiagnosticsInput['page']): string {
  return (
    lines([
      ['Page', p.route],
      ['Browser', p.userAgent ? browserOf(p.userAgent) : null],
      ['Screen', p.screen],
      ['Theme', p.theme],
    ]) || 'Nothing known about the page.'
  )
}

const hasErrors = (e: DiagnosticsInput['errors']) => e.browser.length + e.server.length > 0

function errors(e: DiagnosticsInput['errors']): string {
  if (!hasErrors(e)) return 'No errors since the panel started.'
  const line = (x: RecentError) =>
    [x.at, x.status ? String(x.status) : null, x.route, x.message].filter(Boolean).join(' ')
  const parts: string[] = []
  if (e.browser.length) parts.push('In this browser:', ...e.browser.map(line))
  if (e.server.length) {
    if (parts.length) parts.push('')
    parts.push('On the server:', ...e.server.map(line))
  }
  return parts.join('\n')
}

/** One content item as `kind name version`, never its full download link. */
export function contentLine(c: ContentItem): string {
  const off = c.enabled === false ? ' (switched off)' : ''
  if ('modrinth' in c)
    return `${c.kind ?? 'mod'} ${c.modrinth} ${c.version ?? 'newest'} (Modrinth)${off}`
  if ('hangar' in c) return `plugin ${c.hangar} ${c.version ?? 'newest'} (Hangar)${off}`
  if ('vanillatweaks' in c)
    return `${c.tweak === 'crafting' ? 'crafting tweak' : 'datapack'} ${c.vanillatweaks} (Vanilla Tweaks)${off}`
  let file = c.filename
  if (!file) {
    try {
      file = decodeURIComponent(new URL(c.url).pathname.split('/').pop() || '') || undefined
    } catch {
      file = undefined
    }
  }
  return `${c.kind} ${file ?? 'from a link'} (link)${off}`
}

/** "Firefox 133 on Linux", from a User-Agent, or the User-Agent itself when it's unusual. */
export function browserOf(ua: string): string {
  const os = /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad|iPod/.test(ua)
      ? 'iOS'
      : /Mac OS X|Macintosh/.test(ua)
        ? 'macOS'
        : /Windows/.test(ua)
          ? 'Windows'
          : /CrOS/.test(ua)
            ? 'ChromeOS'
            : /Linux/.test(ua)
              ? 'Linux'
              : null
  const pick = (re: RegExp, name: string) => {
    const m = re.exec(ua)
    return m ? `${name} ${m[1]}` : null
  }
  const browser =
    pick(/Firefox\/(\d+)/, 'Firefox') ??
    pick(/Edg\w*\/(\d+)/, 'Edge') ??
    pick(/OPR\/(\d+)/, 'Opera') ??
    pick(/(?:Chrome|CriOS)\/(\d+)/, 'Chrome') ??
    (/Safari\//.test(ua) ? pick(/Version\/(\d+(?:\.\d+)?)/, 'Safari') : null)
  if (!browser) return ua.slice(0, 200)
  return os ? `${browser} on ${os}` : browser
}
