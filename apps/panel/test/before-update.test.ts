import { afterEach, describe, expect, it } from 'bun:test'
import {
  beforeUpdate,
  forgetChecked,
  RELEASE_KEY,
  signedBy,
  skippedReleases,
  sumFor,
} from '../server/before-update'
import type { Release } from '../server/updates'

const rel = (version: string, prerelease = false): Release => ({
  version,
  notes: '',
  url: `https://x/v${version}`,
  publishedAt: '2026-12-21T00:00:00Z',
  prerelease,
})

const sha = (text: string) => new Bun.CryptoHasher('sha256').update(text).digest('hex')

/** A key pair standing in for the release key, and a fake GitHub serving signed releases. */
async function fakeReleases(files: Record<string, { changes?: unknown; tamper?: boolean }>) {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey))
  const pem = `-----BEGIN PUBLIC KEY-----\n${spki.toBase64()}\n-----END PUBLIC KEY-----\n`
  const served = new Map<string, string>()
  for (const [version, f] of Object.entries(files)) {
    let sums = `${sha('tarball')}  flytower-${version}-linux-amd64.tar.gz\n`
    if (f.changes) {
      const text = JSON.stringify({ version, changes: f.changes })
      served.set(`v${version}/CHANGES.json`, f.tamper ? `${text} ` : text)
      sums += `${sha(text)}  CHANGES.json\n`
    }
    const sig = await crypto.subtle.sign('Ed25519', pair.privateKey, new TextEncoder().encode(sums))
    served.set(`v${version}/SHA256SUMS`, sums)
    served.set(`v${version}/SHA256SUMS.sig`, new Uint8Array(sig).toBase64())
  }
  const asked: string[] = []
  const fetchImpl = async (url: string) => {
    const path = url.replace(/^.*\/releases\/download\//, '')
    asked.push(path)
    const body = served.get(path)
    return body === undefined ? new Response('', { status: 404 }) : new Response(body)
  }
  return { pem, fetchImpl, asked }
}

const breaking = (text: string, area = 'agent') => ({
  type: 'breaking',
  area,
  text,
  upgrade: 'Do this first.',
  issues: [],
  pr: null,
})

afterEach(forgetChecked)

describe('before you update', () => {
  it('builds in the same release key as the installer and agent', async () => {
    const file = await Bun.file(
      new URL('../../../installer/release-key.pem', import.meta.url),
    ).text()
    expect(RELEASE_KEY).toBe(file)
  })

  it('takes in every release after the running one, up to the target', () => {
    const list = [rel('2027.1.1'), rel('2026.12.2'), rel('2026.12.1'), rel('1.6.0-beta.3', true)]
    expect(skippedReleases(list, '1.6.0-beta.3', '2027.1.1').map((r) => r.version)).toEqual([
      '2026.12.1',
      '2026.12.2',
      '2027.1.1',
    ])
    expect(skippedReleases(list, '2026.12.1', '2026.12.2').map((r) => r.version)).toEqual([
      '2026.12.2',
    ])
  })

  it('reads sums like sha256sum writes them', () => {
    const sums = `${'a'.repeat(64)}  install.sh\n${'b'.repeat(64)} *CHANGES.json\n`
    expect(sumFor(sums, 'CHANGES.json')).toBe('b'.repeat(64))
    expect(sumFor(sums, 'MIGRATIONS')).toBeNull()
  })

  it('shows breaking notes from every release skipped, oldest first', async () => {
    const { pem, fetchImpl } = await fakeReleases({
      '2026.12.1': { changes: [{ ...breaking('Old one.'), type: 'feature' }] },
      '2026.12.2': { changes: [breaking('Needs Java 25.')] },
      '2027.1.1': { changes: [breaking('Router moves to port 25566.', 'router')] },
    })
    const list = [rel('2027.1.1'), rel('2026.12.2'), rel('2026.12.1')]
    const before = await beforeUpdate(list, '2026.12.1', '2027.1.1', fetchImpl, pem)
    expect(before.unread).toEqual([])
    expect(before.notes.map((n) => [n.version, n.area, n.text, n.upgrade])).toEqual([
      ['2026.12.2', 'agent', 'Needs Java 25.', 'Do this first.'],
      ['2027.1.1', 'router', 'Router moves to port 25566.', 'Do this first.'],
    ])
  })

  it('has nothing to say for releases from before CHANGES.json', async () => {
    const { pem, fetchImpl } = await fakeReleases({ '1.5.0': {} })
    const before = await beforeUpdate([rel('1.5.0')], '1.4.3', '1.5.0', fetchImpl, pem)
    expect(before).toEqual({ notes: [], unread: [] })
  })

  it("names a release it couldn't check, rather than showing what it can't trust", async () => {
    const { pem, fetchImpl } = await fakeReleases({
      '2026.12.2': { changes: [breaking('Tampered.')], tamper: true },
    })
    const other = await fakeReleases({ '2026.12.3': { changes: [breaking('Wrong key.')] } })
    const list = [rel('2026.12.3'), rel('2026.12.2')]
    const both = async (url: string) =>
      url.includes('2026.12.3') ? other.fetchImpl(url) : fetchImpl(url)
    const before = await beforeUpdate(list, '2026.12.1', '2026.12.3', both, pem)
    expect(before.notes).toEqual([])
    expect(before.unread.map((u) => u.version)).toEqual(['2026.12.2', '2026.12.3'])
  })

  it('checks each release once', async () => {
    const { pem, fetchImpl, asked } = await fakeReleases({
      '2026.12.2': { changes: [breaking('Once.')] },
    })
    await beforeUpdate([rel('2026.12.2')], '2026.12.1', '2026.12.2', fetchImpl, pem)
    const n = asked.length
    await beforeUpdate([rel('2026.12.2')], '2026.12.1', '2026.12.2', fetchImpl, pem)
    expect(asked.length).toBe(n)
  })

  it('refuses a signature from another key', async () => {
    const { pem } = await fakeReleases({})
    expect(await signedBy('x', 'AAAA', pem)).toBe(false)
    expect(await signedBy('x', 'not base64!', RELEASE_KEY)).toBe(false)
  })
})
