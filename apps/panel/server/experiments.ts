/**
 * Experiments: test builds of pull requests (`pr-<number>`) and nightlies of every experiment
 * pull request (`nightly-<YYYY-MM-DD>`), and the pull requests behind them. Installing one is
 * the agent's job (`update.try`), with a copy of the database it puts back on the way out.
 */
import { compareVersions, type GitHubRelease } from './updates'

/** The label that offers a pull request to people trying experiments, and puts it in nightlies. */
export const EXPERIMENT_LABEL = 'experiment'

const REPO = 'teamflytower/flytower'
const API = `https://api.github.com/repos/${REPO}`

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

/** What the build workflows write into a test build's release text, for the panel to read. */
export interface BuildNote {
  /** A pull request build's number. */
  pr?: number
  /** The commit built (a pull request's head, or main for a nightly). */
  head?: string
  /** How many commits main had that the pull request didn't, when it was built. */
  behind?: number
  /** A nightly's pull requests, with the head commit of each. */
  included?: { number: number; title?: string; head: string }[]
  /** Pull requests a nightly left out, and why. */
  skipped?: { number: number; title?: string; reason: string }[]
}

export interface TestBuild {
  tag: string
  kind: 'pr' | 'nightly'
  version: string
  url: string
  publishedAt: string
  /** The release text, without the machine-readable note. */
  notes: string
  note: BuildNote | null
}

export interface ExperimentPull {
  number: number
  title: string
  body: string
  author: string
  url: string
  head: string
  draft: boolean
  updatedAt: string
}

/** A pull request on offer, with its build. */
export interface OfferedPull extends ExperimentPull {
  build: TestBuild
  /** Commits behind main when built, if the build says. */
  behind: number | null
  /** The pull request has moved on since the build; a newer one is on its way. */
  stale: boolean
}

const NOTE = /<!--\s*flytower-build\s+(\{[\s\S]*?\})\s*-->/

/** The note in a release text, if there is one and it reads. */
export function readNote(body: string | null): BuildNote | null {
  const m = body?.match(NOTE)
  if (!m) return null
  try {
    const note = JSON.parse(m[1]!) as unknown
    return note && typeof note === 'object' ? (note as BuildNote) : null
  } catch {
    return null
  }
}

/** Writes a note for a release text (the build workflows do the same in shell). */
export function writeNote(note: BuildNote): string {
  return `<!-- flytower-build ${JSON.stringify(note)} -->`
}

/**
 * The test build a version belongs to, as the agent reads it: `1.6.0-pr.360.3` is `pr-360`,
 * `1.6.0-nightly.20261218.1` is `nightly-2026-12-18`. `null` for releases.
 */
export function buildOf(
  version: string,
): { tag: string; kind: 'pr' | 'nightly'; number: number | null } | null {
  const m = version.match(
    /^\d+\.\d+\.\d+-(?:pr\.([1-9]\d{0,5})|nightly\.(\d{4})(\d{2})(\d{2}))\.\d+$/,
  )
  if (!m) return null
  if (m[1]) return { tag: `pr-${m[1]}`, kind: 'pr', number: Number(m[1]) }
  return { tag: `nightly-${m[2]}-${m[3]}-${m[4]}`, kind: 'nightly', number: null }
}

/** Signed test builds from GitHub's release list, newest first. */
export function testBuildsFrom(raw: GitHubRelease[]): TestBuild[] {
  const builds: TestBuild[] = []
  for (const r of raw) {
    if (r.draft || !/^(pr-[1-9]\d{0,5}|nightly-\d{4}-\d{2}-\d{2})$/.test(r.tag_name)) continue
    if (!r.assets.some((a) => a.name === 'SHA256SUMS.sig')) continue
    // The version is in the archives' names, and must belong to the tag.
    const version = r.assets
      .map((a) => a.name.match(/^flytower-(.+)-linux-(?:amd64|arm64)\.tar\.gz$/)?.[1])
      .find((v) => v && buildOf(v)?.tag === r.tag_name)
    if (!version) continue
    builds.push({
      tag: r.tag_name,
      kind: r.tag_name.startsWith('pr-') ? 'pr' : 'nightly',
      version,
      url: r.html_url,
      publishedAt: r.published_at,
      notes: (r.body ?? '').replace(NOTE, '').trim(),
      note: readNote(r.body),
    })
  }
  return builds.sort((a, b) => compareVersions(b.version, a.version))
}

/** The newest nightly, if any. */
export function newestNightly(builds: TestBuild[]): TestBuild | null {
  return builds.find((b) => b.kind === 'nightly') ?? null
}

interface GitHubPull {
  number: number
  title: string
  body: string | null
  html_url: string
  draft?: boolean
  updated_at: string
  user: { login: string } | null
  labels: { name: string }[]
  head: { sha: string; repo: { full_name: string } | null }
}

/** Open pull requests labelled `experiment`, from this repository (forks get no builds). */
export function experimentPullsFrom(raw: GitHubPull[]): ExperimentPull[] {
  return raw
    .filter((p) => p.labels.some((l) => l.name === EXPERIMENT_LABEL))
    .filter((p) => p.head.repo?.full_name === REPO)
    .map((p) => ({
      number: p.number,
      title: p.title,
      body: p.body ?? '',
      author: p.user?.login ?? '',
      url: p.html_url,
      head: p.head.sha,
      draft: !!p.draft,
      updatedAt: p.updated_at,
    }))
}

/** The experiment pull requests that have a build, newest first. */
export function offeredPulls(pulls: ExperimentPull[], builds: TestBuild[]): OfferedPull[] {
  const byTag = new Map(builds.map((b) => [b.tag, b]))
  return pulls
    .flatMap((p) => {
      const build = byTag.get(`pr-${p.number}`)
      if (!build) return []
      return [
        {
          ...p,
          build,
          behind: typeof build.note?.behind === 'number' ? build.note.behind : null,
          stale: !!build.note?.head && build.note.head !== p.head,
        },
      ]
    })
    .sort((a, b) => b.number - a.number)
}

const headers = { accept: 'application/vnd.github+json', 'user-agent': 'flytower-panel' }

/** Open experiment pull requests, through GitHub's API (no token: it's a public repository). */
export async function fetchExperimentPulls(fetchImpl: Fetch = fetch): Promise<ExperimentPull[]> {
  const res = await fetchImpl(`${API}/pulls?state=open&per_page=100`, {
    headers,
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
  return experimentPullsFrom((await res.json()) as GitHubPull[])
}

export interface PullState {
  number: number
  title: string
  url: string
  state: 'open' | 'merged' | 'closed'
}

/** Whether a pull request is still open, merged or closed. */
export async function fetchPullState(number: number, fetchImpl: Fetch = fetch): Promise<PullState> {
  const res = await fetchImpl(`${API}/pulls/${number}`, {
    headers,
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
  const p = (await res.json()) as GitHubPull & { state: string; merged_at: string | null }
  return {
    number,
    title: p.title,
    url: p.html_url,
    state: p.merged_at ? 'merged' : p.state === 'open' ? 'open' : 'closed',
  }
}

/** A pull request's page, for when GitHub can't be asked. */
export const pullUrl = (number: number) => `https://github.com/${REPO}/pull/${number}`
