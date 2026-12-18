import { describe, expect, it } from 'bun:test'
import {
  buildOf,
  experimentPullsFrom,
  newestNightly,
  offeredPulls,
  readNote,
  testBuildsFrom,
  writeNote,
} from '../server/experiments'
import { releasesFrom, type GitHubRelease } from '../server/updates'
import { describeAudit } from '../shared/utils/audit'

const release = (tag: string, version: string | null, body = '', signed = true): GitHubRelease => ({
  tag_name: tag,
  body,
  html_url: `https://x/${tag}`,
  published_at: '2026-12-18T03:00:00Z',
  draft: false,
  prerelease: true,
  assets: [
    { name: 'SHA256SUMS' },
    ...(signed ? [{ name: 'SHA256SUMS.sig' }] : []),
    ...(version
      ? [
          { name: `flytower-${version}-linux-amd64.tar.gz` },
          { name: `flytower-${version}-linux-arm64.tar.gz` },
        ]
      : []),
  ],
})

const pull = (
  number: number,
  labels: string[],
  head = `sha${number}`,
  repo = 'teamflytower/flytower',
) => ({
  number,
  title: `Pull ${number}`,
  body: `What #${number} does`,
  html_url: `https://github.com/teamflytower/flytower/pull/${number}`,
  draft: false,
  updated_at: '2026-12-18T00:00:00Z',
  user: { login: 'MattA-Official' },
  labels: labels.map((name) => ({ name })),
  head: { sha: head, repo: { full_name: repo } },
})

describe('experiments', () => {
  it('reads the build a version belongs to, as the agent does', () => {
    expect(buildOf('1.6.0-pr.116.3')).toEqual({ tag: 'pr-116', kind: 'pr', number: 116 })
    expect(buildOf('1.6.0-nightly.20261218.2')).toEqual({
      tag: 'nightly-2026-12-18',
      kind: 'nightly',
      number: null,
    })
    for (const v of [
      '1.6.0',
      '1.6.0-beta.1',
      '1.6.0-pr.116',
      '1.6.0-pr.0.1',
      '1.6.0-nightly.2026.1',
    ])
      expect(buildOf(v)).toBeNull()
  })

  it('round-trips the note the build workflows write', () => {
    const note = { pr: 116, head: 'abc', behind: 3 }
    expect(readNote(`Test build.\n\n${writeNote(note)}\n`)).toEqual(note)
    expect(readNote('no note')).toBeNull()
    expect(readNote('<!-- flytower-build {broken -->')).toBeNull()
  })

  it('lists signed test builds whose archives match their tag, newest first', () => {
    const builds = testBuildsFrom([
      release('v1.5.2', '1.5.2'),
      release(
        'pr-116',
        '1.6.0-pr.116.3',
        `Notes\n${writeNote({ pr: 116, head: 'sha116', behind: 2 })}`,
      ),
      release('pr-117', '1.6.0-pr.117.1', '', false),
      release('pr-118', '1.6.0-pr.999.1'),
      release('nightly-2026-12-17', '1.6.0-nightly.20261217.1'),
      release('nightly-2026-12-18', '1.6.0-nightly.20261218.4'),
    ])
    expect(builds.map((b) => b.tag)).toEqual(['pr-116', 'nightly-2026-12-18', 'nightly-2026-12-17'])
    expect(builds[0]!.notes).toBe('Notes')
    expect(builds[0]!.note?.behind).toBe(2)
    expect(newestNightly(builds)?.version).toBe('1.6.0-nightly.20261218.4')
  })

  it('never offers a test build as a release', () => {
    const list = releasesFrom([
      release('v1.5.2', '1.5.2'),
      release('nightly-2026-12-18', '1.6.0-nightly.20261218.1'),
    ])
    expect(list.map((r) => r.version)).toEqual(['1.5.2'])
  })

  it('offers only experiment pull requests from this repository that have a build', () => {
    const pulls = experimentPullsFrom([
      pull(116, ['experiment']),
      pull(117, ['type:feature']),
      pull(118, ['experiment'], 'sha118', 'someone/fork'),
      pull(119, ['experiment'], 'moved-on'),
      pull(120, ['experiment']),
    ])
    expect(pulls.map((p) => p.number)).toEqual([116, 119, 120])
    const offered = offeredPulls(
      pulls,
      testBuildsFrom([
        release('pr-116', '1.6.0-pr.116.3', writeNote({ pr: 116, head: 'sha116', behind: 2 })),
        release('pr-119', '1.6.0-pr.119.1', writeNote({ pr: 119, head: 'sha119' })),
      ]),
    )
    expect(offered.map((p) => [p.number, p.behind, p.stale])).toEqual([
      [119, null, true],
      [116, 2, false],
    ])
  })

  it('describes switches in Activity', () => {
    expect(describeAudit('update.try', 'pr-116', { version: '1.6.0-pr.116.3' })).toBe(
      'Tried pull request #116 (1.6.0-pr.116.3)',
    )
    expect(
      describeAudit('update.try', 'nightly-2026-12-18', { version: '1.6.0-nightly.20261218.1' }),
    ).toBe('Switched to the nightly build 1.6.0-nightly.20261218.1')
    expect(describeAudit('update.leave', 'pr-116', { version: '1.5.2' })).toContain(
      'Went back from the test build pr-116 to Flytower 1.5.2',
    )
  })
})
