/**
 * Reports from the panel (#405): a bug or an idea, sent to Flytower, opened as a GitHub issue,
 * copied as text, or passed to the install's admins. Shared by the form and the panel's API.
 */

export const FEEDBACK_KINDS = { bug: 'Something broke', idea: 'An idea' } as const
export type FeedbackKind = keyof typeof FEEDBACK_KINDS

/** One part of the diagnostics, from `GET /api/feedback/diagnostics` (#409), already scrubbed. */
export interface DiagnosticsSection {
  id: 'about' | 'page' | 'errors' | 'server' | 'content' | 'logs'
  title: string
  defaultOn: boolean
  text: string
}

export interface Diagnostics {
  sections: DiagnosticsSection[]
  scrubbedAt: string
}

export const TITLE_MAX = 200
export const TEXT_MAX = 20_000
/** Everything but screenshots: what Flytower's intake takes. */
export const BODY_MAX = 64 * 1024
export const SCREENSHOT_MAX = 3
export const SCREENSHOT_BYTES = 2 * 1024 * 1024
export const SCREENSHOT_TYPES = ['image/png', 'image/jpeg'] as const
export type ScreenshotType = (typeof SCREENSHOT_TYPES)[number]

/**
 * Past this, a pre-filled GitHub link gets unreliable (browsers and GitHub cut long addresses),
 * so the diagnostics go to the clipboard instead, to paste into the issue.
 */
export const GITHUB_URL_MAX = 8_000

/** What someone wrote, before it goes anywhere. */
export interface ReportDraft {
  kind: FeedbackKind
  title: string
  text: string
  /** The panel route it's about, like /servers/survival. */
  page: string
  version: string
  /** The diagnostics sections they kept switched on, joined (see `joinDiagnostics`). */
  diagnostics: string
}

/** The sections that are switched on, each under its title. Empty when none are. */
export function joinDiagnostics(sections: { title: string; text: string; on: boolean }[]): string {
  return sections
    .filter((s) => s.on && s.text.trim())
    .map((s) => `## ${s.title}\n\n${s.text.trim()}`)
    .join('\n\n')
}

/** The report as plain text, for copying anywhere. */
export function reportText(d: ReportDraft): string {
  const lines = [
    `${FEEDBACK_KINDS[d.kind]}: ${d.title.trim()}`,
    '',
    d.text.trim(),
    '',
    `Flytower ${d.version}${d.page ? `, on ${d.page}` : ''}`,
  ]
  if (d.diagnostics.trim()) lines.push('', '# Diagnostics', '', d.diagnostics.trim())
  return lines.join('\n')
}

/**
 * A pre-filled "new issue" link for the repo's bug or idea form (.github/ISSUE_TEMPLATE, field
 * ids kept stable for this). Diagnostics are left out when they'd make the link too long, and
 * `diagnosticsLeftOut` says so, so the form can put them on the clipboard instead.
 */
export function githubIssueUrl(
  repo: string,
  d: ReportDraft,
): { url: string; diagnosticsLeftOut: boolean } {
  const base = `https://github.com/${repo}/issues/new`
  const text = d.text.trim()
  const fields: Record<string, string> =
    d.kind === 'bug'
      ? { template: 'bug.yml', title: d.title.trim(), version: d.version, what: text }
      : { template: 'idea.yml', title: d.title.trim(), version: d.version, idea: text }
  const page = d.page ? `\n\nOn ${d.page}` : ''
  if (d.kind === 'bug') fields.what += page
  else fields.idea += page
  const build = (extra: Record<string, string>) =>
    `${base}?${new URLSearchParams({ ...fields, ...extra }).toString()}`
  const diagnostics = d.diagnostics.trim()
  if (diagnostics) {
    const full = build({ diagnostics })
    if (full.length <= GITHUB_URL_MAX) return { url: full, diagnosticsLeftOut: false }
    return {
      url: build({ diagnostics: 'Pasted below from the clipboard.' }),
      diagnosticsLeftOut: true,
    }
  }
  return { url: build({}), diagnosticsLeftOut: false }
}

/** Where GitHub takes private security reports for `repo`. */
export function securityReportUrl(repo: string): string {
  return `https://github.com/${repo}/security/advisories/new`
}

/** An open issue that may already cover what someone's writing about. */
export interface SimilarIssue {
  number: number
  title: string
  url: string
}

/** Words too common to find anything with. */
const STOP_WORDS = new Set(
  'the and for but not does doesn don won can cant when what with this that from have has into its after before then than there their they them you your are was were will would should could just only also some any all get got make made like page panel flytower'.split(
    ' ',
  ),
)

/**
 * Words worth searching GitHub with, from what someone typed: letters and digits only (so
 * nothing they type becomes a search qualifier), short and common words dropped, five at most
 * (GitHub allows five ORs).
 */
export function searchWords(text: string): string[] {
  const words = text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w))
  return [...new Set(words)].slice(0, 5)
}

/** `repo` as an owner/name GitHub accepts, or null. */
export function validRepo(repo: string): string | null {
  return /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(repo) ? repo : null
}
