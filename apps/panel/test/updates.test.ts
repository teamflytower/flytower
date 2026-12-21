import { describe, expect, it } from 'bun:test'
import { compareVersions, listReleases, offered, releasedIn, releaseOf } from '../server/updates'

const rel = (tag: string, signed = true, prerelease = false) => ({
  tag_name: tag,
  body: `notes ${tag}`,
  html_url: `https://x/${tag}`,
  published_at: '2026-11-09T00:00:00Z',
  draft: false,
  prerelease,
  assets: signed ? [{ name: 'SHA256SUMS' }, { name: 'SHA256SUMS.sig' }] : [{ name: 'SHA256SUMS' }],
})

describe('updates', () => {
  it('orders versions', () => {
    expect(compareVersions('0.5.0', '0.4.9')).toBeGreaterThan(0)
    expect(compareVersions('0.10.0', '0.9.0')).toBeGreaterThan(0)
    expect(compareVersions('1.0.0-rc.1', '1.0.0')).toBeLessThan(0)
    expect(compareVersions('0.4.0', 'v0.4.0')).toBe(0)
  })

  it('orders pre-releases part by part', () => {
    expect(compareVersions('1.1.0-beta.10', '1.1.0-beta.9')).toBeGreaterThan(0)
    expect(compareVersions('1.1.0-beta.2', '1.1.0-rc.1')).toBeLessThan(0)
    expect(compareVersions('1.1.0-beta', '1.1.0-beta.1')).toBeLessThan(0)
    expect(compareVersions('1.1.0-beta.3', '1.1.0')).toBeLessThan(0)
    expect(compareVersions('1.1.0-beta.1', '1.0.1')).toBeGreaterThan(0)
  })

  it('lists only signed releases, newest first', async () => {
    const list = await listReleases(async () =>
      Response.json([rel('v0.4.0', false), rel('v0.6.0'), rel('v0.5.0')]),
    )
    expect(list.map((r) => r.version)).toEqual(['0.6.0', '0.5.0'])
  })

  it('skips pull request test builds', async () => {
    const list = await listReleases(async () =>
      Response.json([rel('pr-74', true, true), rel('v1.0.0')]),
    )
    expect(list.map((r) => r.version)).toEqual(['1.0.0'])
  })

  it('never offers betas, now every release is stable', async () => {
    const list = await listReleases(async () =>
      Response.json([
        rel('v1.0.0'),
        rel('v1.1.0-beta.1', true, true),
        rel('v1.0.1'),
        // Marked as a pre-release on GitHub without a -suffix still counts as a beta.
        rel('v1.0.2', true, true),
      ]),
    )
    expect(offered(list).map((r) => r.version)).toEqual(['1.0.1', '1.0.0'])
    expect(list.find((r) => r.version === '1.1.0-beta.1')?.prerelease).toBe(true)
  })

  it('orders year.month.count versions after every 1.x', () => {
    expect(compareVersions('2026.12.1', '1.6.0')).toBeGreaterThan(0)
    expect(compareVersions('2026.12.1', '1.6.0-beta.1')).toBeGreaterThan(0)
    expect(compareVersions('2026.12.1', '1.4.3-native.1')).toBeGreaterThan(0)
    expect(compareVersions('2026.12.2', '2026.12.1')).toBeGreaterThan(0)
    expect(compareVersions('2026.12.10', '2026.12.9')).toBeGreaterThan(0)
    expect(compareVersions('2027.1.1', '2026.12.10')).toBeGreaterThan(0)
    expect(compareVersions('v2026.12.1', '2026.12.1')).toBe(0)
  })

  it('offers a box on a beta the first year.month.count release', async () => {
    const list = await listReleases(async () =>
      Response.json([rel('v1.6.0-beta.1', true, true), rel('v2026.12.1'), rel('v1.5.0')]),
    )
    const newest = offered(list)[0]!
    expect(newest.version).toBe('2026.12.1')
    expect(compareVersions(newest.version, '1.6.0-beta.1')).toBeGreaterThan(0)
  })

  it('knows which release a native build went with', () => {
    expect(releaseOf('1.2.0-beta.2.native.1')).toBe('1.2.0-beta.2')
    expect(releaseOf('1.4.3-native.1')).toBe('1.4.3')
    expect(releaseOf('1.4.3')).toBe('1.4.3')
    expect(releaseOf('1.5.0-beta.1')).toBe('1.5.0-beta.1')
  })

  it('reads v tags only, now native- tags are retired', async () => {
    const list = await listReleases(async () =>
      Response.json([
        rel('v1.5.0'),
        rel('native-1.4.3-native.1', true, true),
        // Mislabelled: a native version under a v tag.
        rel('v1.4.3-native.2', true, true),
        rel('v1.4.3'),
      ]),
    )
    expect(list.map((r) => r.version)).toEqual(['1.5.0', '1.4.3'])
  })

  it('offers a box on a native build the next release', async () => {
    const list = await listReleases(async () => Response.json([rel('v1.5.0'), rel('v1.4.3')]))
    const newest = offered(list)[0]!
    expect(compareVersions(newest.version, '1.4.3-native.1')).toBeGreaterThan(0)
  })

  it('knows when the running version was released', () => {
    const list = [
      { ...rel('v2026.12.1'), published_at: '2026-12-21T10:00:00Z' },
      rel('v1.4.3'),
      rel('native-1.4.3-native.1', true, true),
      rel('nightly-2026-12-20', true, true),
    ]
    expect(releasedIn(list, '2026.12.1')).toBe('2026-12-21T10:00:00Z')
    expect(releasedIn(list, '1.4.3')).toBe('2026-11-09T00:00:00Z')
    // A native build, a nightly or a version GitHub doesn't list has no date.
    expect(releasedIn(list, '1.4.3-native.1')).toBeNull()
    expect(releasedIn(list, '0.1.0-nightly.20261220.1')).toBeNull()
    expect(releasedIn(list, '2026.12.2')).toBeNull()
  })
})
