/** Finding newer Flytower releases on GitHub. Installing them is the agent's job. */
import { compareVersions } from '@flytower/protocol'

export interface Release {
  version: string
  notes: string
  url: string
  publishedAt: string
  /** A pre-release on GitHub, or a version like 1.1.0-beta.1: from before the Beta channel ended. */
  prerelease: boolean
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

// 100, the most GitHub gives at once, so pull request builds and nightlies (releases too) can't
// push real releases off the page.
const API = 'https://api.github.com/repos/teamflytower/flytower/releases?per_page=100'

/** A release as GitHub's API lists it, as far as Flytower reads it. */
export interface GitHubRelease {
  tag_name: string
  body: string | null
  html_url: string
  published_at: string
  draft: boolean
  prerelease?: boolean
  assets: { name: string }[]
}

/** Every release GitHub lists, test builds included. */
export async function fetchReleases(fetchImpl: Fetch = fetch): Promise<GitHubRelease[]> {
  const res = await fetchImpl(API, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'flytower-panel' },
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
  return (await res.json()) as GitHubRelease[]
}

const isPre = (version: string) => version.replace(/^v/, '').includes('-')

const NATIVE = /[-.]native\.\d+$/

/**
 * The release a version goes with. From 1.2 to 1.4, native builds (the Rust agent, before
 * every release had it) added a counter to the release they were built alongside:
 * 1.2.0-beta.2.native.1 went with 1.2.0-beta.2, and 1.2.0-native.1 with 1.2.0. Since 1.5.0
 * every release has the Rust agent, and there are no more native builds.
 */
export const releaseOf = (version: string) =>
  /-(.+\.)?native\.\d+$/.test(version) ? version.replace(NATIVE, '') : version

export { compareVersions }

/** Signed releases, newest first. Releases from before signing can't be installed. */
export async function listReleases(fetchImpl: Fetch = fetch): Promise<Release[]> {
  return releasesFrom(await fetchReleases(fetchImpl))
}

/** Signed releases from GitHub's list, newest first. */
export function releasesFrom(body: GitHubRelease[]): Release[] {
  return (
    body
      // Only v tags: the native- tags of 1.2 to 1.4 are retired.
      .filter((r) => !r.draft && /^v\d+\.\d+\.\d+/.test(r.tag_name))
      .filter((r) => r.assets.some((a) => a.name === 'SHA256SUMS.sig'))
      .map((r) => {
        const version = r.tag_name.replace(/^v/, '')
        return {
          version,
          notes: r.body ?? '',
          url: r.html_url,
          publishedAt: r.published_at,
          prerelease: !!r.prerelease || isPre(version),
        }
      })
      // A native-looking version under a v tag is a mistake: skip it.
      .filter((r) => releaseOf(r.version) === r.version)
      .sort((a, b) => compareVersions(b.version, a.version))
  )
}

/**
 * Releases offered as updates. Every release goes straight to Stable now, so the Beta channel
 * has ended; the betas from before it (pre-releases) are never offered. A box still on a beta
 * is offered the next stable release, which is newer: 2026.12.1 is newer than any 1.x.
 */
export function offered(releases: Release[]): Release[] {
  return releases.filter((r) => !r.prerelease)
}

let cache: { at: number; raw: GitHubRelease[] } | null = null

/** GitHub's release list, checked at most hourly (or every `maxAgeMs`). */
export async function cachedReleases(force = false, maxAgeMs = 60 * 60_000) {
  if (force || !cache || Date.now() - cache.at > maxAgeMs) {
    cache = { at: Date.now(), raw: await fetchReleases() }
  }
  return cache.raw
}

/** The newest release, with GitHub checked at most hourly. */
export async function newestRelease(force = false): Promise<Release | null> {
  return offered(releasesFrom(await cachedReleases(force)))[0] ?? null
}

/** When `version` was released, from GitHub's list; null for a test build or an unknown one. */
export function releasedIn(body: GitHubRelease[], version: string): string | null {
  return releasesFrom(body).find((r) => r.version === version)?.publishedAt ?? null
}

/** When a version was released, with GitHub checked at most hourly. */
export async function releasedAt(version: string, force = false): Promise<string | null> {
  return releasedIn(await cachedReleases(force), version)
}
