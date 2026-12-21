/**
 * "Before you update": the breaking notes of every release an update would skip over. Each
 * release from 2026.12.1 ships CHANGES.json, listed in its signed SHA256SUMS, so the notes are
 * checked against Flytower's release key before they're shown.
 */
import { compareVersions } from '@flytower/protocol'
import type { Release } from './updates'

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

/** installer/release-key.pem, which the agent and installer build in too (a test keeps them equal). */
export const RELEASE_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAvYI8I2s8fiJ85JYPWsQCU56IZCNqHv+jJB3CqjERe+U=
-----END PUBLIC KEY-----
`

const DOWNLOADS = 'https://github.com/teamflytower/flytower/releases/download'

/** One breaking change, with the release it came in. */
export interface BreakingNote {
  version: string
  area: string
  text: string
  /** What to do, from the note's "To update:" paragraph. */
  upgrade: string | null
  issues: number[]
  pr: number | null
}

export interface BeforeUpdate {
  notes: BreakingNote[]
  /** Releases whose notes couldn't be fetched or checked, so the person looks for themselves. */
  unread: { version: string; url: string }[]
}

/** CHANGES.json, as scripts/release-notes.ts writes it. */
interface ChangesFile {
  version: string
  changes: {
    type: string
    area: string
    text: string
    upgrade?: string | null
    issues: number[]
    pr: number | null
  }[]
}

/** The releases an update from `current` to `target` takes in, oldest first, target included. */
export function skippedReleases(releases: Release[], current: string, target: string): Release[] {
  return releases
    .filter((r) => !r.prerelease)
    .filter((r) => compareVersions(r.version, current) > 0)
    .filter((r) => compareVersions(r.version, target) <= 0)
    .sort((a, b) => compareVersions(a.version, b.version))
}

/** Whether `sums` is signed by `pem`'s Ed25519 key, as the agent checks it. */
export async function signedBy(sums: string, signature: string, pem: string): Promise<boolean> {
  try {
    const der = Uint8Array.fromBase64(pem.replace(/-----[^-]+-----|\s/g, ''))
    const key = await crypto.subtle.importKey('spki', der, { name: 'Ed25519' }, false, ['verify'])
    const sig = Uint8Array.fromBase64(signature.trim())
    return await crypto.subtle.verify('Ed25519', key, sig, new TextEncoder().encode(sums))
  } catch {
    return false
  }
}

/** The SHA-256 a SHA256SUMS text gives `file`, or null. */
export function sumFor(sums: string, file: string): string | null {
  for (const line of sums.split('\n')) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(line.trim())
    if (m && m[2] === file) return m[1]!
  }
  return null
}

// Releases don't change once published, so each one is checked once.
const checked = new Map<string, ChangesFile | null>()

/**
 * A release's CHANGES.json, checked against its signed sums; null for a release from before
 * CHANGES.json. Throws when it can't be fetched or doesn't check out.
 */
export async function changesOf(
  version: string,
  fetchImpl: Fetch = fetch,
  key = RELEASE_KEY,
): Promise<ChangesFile | null> {
  if (checked.has(version)) return checked.get(version)!
  const get = async (file: string) => {
    const res = await fetchImpl(`${DOWNLOADS}/v${version}/${file}`, {
      headers: { 'user-agent': 'flytower-panel' },
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) throw new Error(`${file} answered ${res.status}`)
    return res.text()
  }
  const [sums, sig] = await Promise.all([get('SHA256SUMS'), get('SHA256SUMS.sig')])
  if (!(await signedBy(sums, sig, key))) throw new Error("its signature doesn't match")
  const want = sumFor(sums, 'CHANGES.json')
  let file: ChangesFile | null = null
  if (want) {
    const text = await get('CHANGES.json')
    if (new Bun.CryptoHasher('sha256').update(text).digest('hex') !== want) {
      throw new Error("CHANGES.json doesn't match its sum")
    }
    file = JSON.parse(text) as ChangesFile
  }
  checked.set(version, file)
  return file
}

/** Breaking notes for every release from `current` (exclusive) to `target`, oldest first. */
export async function beforeUpdate(
  releases: Release[],
  current: string,
  target: string,
  fetchImpl: Fetch = fetch,
  key = RELEASE_KEY,
): Promise<BeforeUpdate> {
  const out: BeforeUpdate = { notes: [], unread: [] }
  const skipped = skippedReleases(releases, current, target)
  const files = await Promise.all(
    skipped.map((r) => changesOf(r.version, fetchImpl, key).catch(() => undefined)),
  )
  skipped.forEach((r, i) => {
    const file = files[i]
    if (file === undefined) return void out.unread.push({ version: r.version, url: r.url })
    for (const c of file?.changes ?? []) {
      if (c.type !== 'breaking') continue
      out.notes.push({
        version: r.version,
        area: c.area,
        text: c.text,
        upgrade: c.upgrade ?? null,
        issues: c.issues,
        pr: c.pr,
      })
    }
  })
  return out
}

/** Forgets checked releases (for tests). */
export function forgetChecked() {
  checked.clear()
}
