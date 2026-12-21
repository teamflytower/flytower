import { describe, expect, it } from 'bun:test'
import { $ } from 'bun'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  checkPullRequest,
  fileName,
  formatChangeset,
  isChangeset,
  nextVersion,
  parseChangeset,
} from './changeset'

const note = (front: string, body = 'Backups can be encrypted.') => `---\n${front}\n---\n${body}\n`

describe('changeset notes', () => {
  it('reads type, area, issues and the text on one line', () => {
    const c = parseChangeset(
      '.changeset/a.md',
      note('type: feature\narea: panel\nissue: 279, #281', 'Off-site backups can be\nencrypted.'),
    )
    expect(c).toEqual({
      path: '.changeset/a.md',
      type: 'feature',
      area: 'panel',
      issues: [279, 281],
      text: 'Off-site backups can be encrypted.',
    })
  })

  it('says what to fix', () => {
    expect(() => parseChangeset('x.md', 'no front matter')).toThrow('start with a --- block')
    expect(() => parseChangeset('x.md', note('type: feat\narea: panel'))).toThrow('type must be')
    expect(() => parseChangeset('x.md', note('type: fix\narea: kitchen'))).toThrow('area must be')
    expect(() => parseChangeset('x.md', note('type: fix\narea: panel\nissue: soon'))).toThrow(
      "isn't a number",
    )
    expect(() => parseChangeset('x.md', note('type: fix\narea: panel\nscope: x'))).toThrow(
      'unknown key',
    )
    expect(() => parseChangeset('x.md', note('type: fix\narea: panel', ' '))).toThrow(
      'write a sentence',
    )
  })

  it('writes what it reads', () => {
    const c = { type: 'fix' as const, area: 'agent', issues: [12], text: 'Restarts work again.' }
    expect(parseChangeset('.changeset/b.md', formatChangeset(c))).toMatchObject(c)
  })

  it('names files from the issue and first words, without clashing', () => {
    const c = { issues: [279], text: 'Off-site backups can be **encrypted** now.' }
    expect(fileName(c, () => false)).toBe('279-off-site-backups-can-be.md')
    const taken = new Set(['279-off-site-backups-can-be.md'])
    expect(fileName(c, (n) => taken.has(n))).toBe('279-off-site-backups-can-be-2.md')
  })

  it('knows notes from the README and other folders', () => {
    expect(isChangeset('.changeset/a.md')).toBe(true)
    expect(isChangeset('.changeset/README.md')).toBe(false)
    expect(isChangeset('.changeset/old/a.md')).toBe(false)
    expect(isChangeset('docs/a.md')).toBe(false)
  })
})

describe('the pull request check', () => {
  const code = { path: 'apps/panel/server/x.ts', source: null }
  const good = { path: '.changeset/a.md', source: note('type: fix\narea: panel') }

  it('passes with a valid note', () => {
    expect(checkPullRequest([code, good], false).ok).toBe(true)
  })

  it('fails product changes without one, unless labelled', () => {
    expect(checkPullRequest([code], false).ok).toBe(false)
    expect(checkPullRequest([code], true).ok).toBe(true)
  })

  it('fails a broken note even when labelled', () => {
    const bad = { path: '.changeset/b.md', source: note('type: nope\narea: panel') }
    const r = checkPullRequest([code, bad], true)
    expect(r.ok).toBe(false)
    expect(r.messages[0]).toContain('.changeset/b.md')
  })

  it('needs nothing for docs, tests, workflows or the website', () => {
    const paths = ['docs/a.md', 'README.md', '.github/workflows/ci.yml', 'scripts/x.test.ts']
    expect(
      checkPullRequest(
        [...paths, 'apps/site/app.vue'].map((path) => ({ path, source: null })),
        false,
      ).ok,
    ).toBe(true)
  })
})

describe('the next version', () => {
  it('continues a beta line', () => {
    expect(nextVersion('v1.6.0-beta.1', ['feature'], false)).toBe('1.6.0-beta.2')
    expect(nextVersion('v1.6.0-beta.3', [], true)).toBe('1.6.0')
  })

  it('bumps minor for features and breaking changes, patch otherwise', () => {
    expect(nextVersion('v1.6.0', ['fix', 'feature'], true)).toBe('1.7.0')
    expect(nextVersion('v1.6.0', ['breaking'], false)).toBe('1.7.0-beta.1')
    expect(nextVersion('v1.6.0', ['fix', 'internal'], true)).toBe('1.6.1')
  })
})

describe('release notes from changesets', () => {
  it('lists changesets since the last tag, and older work from its commits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'changesets-'))
    const script = join(import.meta.dir, 'release-notes.ts')
    const git = (...args: string[]) => $`git ${args}`.cwd(dir).quiet()
    const commit = async (message: string, files: Record<string, string>) => {
      for (const [path, text] of Object.entries(files)) await Bun.write(join(dir, path), text)
      await git('add', '-A')
      await git('-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-qm', message)
    }

    await git('init', '-q', '-b', 'main')
    await commit('feat: first', { 'a.txt': '1' })
    await git('tag', 'v1.0.0')
    await commit('feat: before changesets', { 'b.txt': '1' })
    await commit('ci: adopt changesets', { '.changeset/README.md': 'Notes go here.' })
    await commit('feat: with a note', {
      '.changeset/12-maps.md': note('type: feature\narea: panel\nissue: 12', 'Maps load faster.'),
      '.changeset/tidy.md': note('type: internal\narea: protocol', 'Tidied.'),
    })
    await commit('fix: no note', { 'c.txt': '1' })
    await git('tag', 'v1.1.0-beta.1')

    const notes = await $`bun ${script} v1.1.0-beta.1`.cwd(dir).quiet().text()
    expect(notes).toContain('### Features')
    expect(notes).toContain('- **panel:** Maps load faster. ([#12](')
    expect(notes).toContain('before changesets')
    expect(notes).not.toContain('Tidied.')
    expect(notes).not.toContain('with a note')
    expect(notes).not.toContain('no note')

    await commit('feat: later', {
      '.changeset/fix.md': note('type: fix\narea: agent', 'Restarts work again.'),
    })
    await git('tag', 'v1.1.0-beta.2')
    const next = await $`bun ${script} v1.1.0-beta.2`.cwd(dir).quiet().text()
    expect(next).toContain('- **agent:** Restarts work again.')
    expect(next).not.toContain('Maps load faster.')
    expect(next).not.toContain('before changesets')
  })

  it('leads with Before you update, and writes CHANGES.json', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'changesets-'))
    const script = join(import.meta.dir, 'release-notes.ts')
    const git = (...args: string[]) =>
      $`git -c user.name=T -c user.email=t@example.com ${args}`.cwd(dir).quiet()
    const commit = async (message: string, files: Record<string, string>) => {
      for (const [path, text] of Object.entries(files)) await Bun.write(join(dir, path), text)
      await git('add', '-A')
      await git('commit', '-qm', message)
    }

    await git('init', '-q', '-b', 'main')
    await commit('ci: adopt changesets', { '.changeset/README.md': 'Notes go here.' })
    await git('tag', 'v2026.12.1')
    await commit('feat: two notes', {
      '.changeset/maps.md': note('type: feature\narea: panel\nissue: 12', 'Maps load faster.'),
      '.changeset/java.md': note(
        'type: breaking\narea: agent',
        'Needs Java 25. Update Java first.',
      ),
      '.github/release-notes/2026.12.2.md': 'A summary.',
    })
    await git('tag', 'v2026.12.2')

    const notes = await $`bun ${script} v2026.12.2 --json ${join(dir, 'CHANGES.json')}`
      .cwd(dir)
      .quiet()
      .text()
    const at = (text: string) => notes.indexOf(text)
    expect(at('### Before you update')).toBe(0)
    expect(at('Needs Java 25.')).toBeLessThan(at('A summary.'))
    expect(at('A summary.')).toBeLessThan(at('### Features'))

    const changes = await Bun.file(join(dir, 'CHANGES.json')).json()
    expect(changes).toEqual({
      version: '2026.12.2',
      previous: '2026.12.1',
      changes: expect.arrayContaining([
        {
          type: 'breaking',
          area: 'agent',
          text: 'Needs Java 25. Update Java first.',
          issues: [],
          pr: null,
        },
        { type: 'feature', area: 'panel', text: 'Maps load faster.', issues: [12], pr: null },
      ]),
    })
    expect(changes.changes).toHaveLength(2)
  })

  it('counts work merged while changesets were being adopted, and lists later work once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'changesets-'))
    const script = join(import.meta.dir, 'release-notes.ts')
    const git = (...args: string[]) =>
      $`git -c user.name=T -c user.email=t@example.com ${args}`.cwd(dir).quiet()
    const commit = async (message: string, files: Record<string, string>) => {
      for (const [path, text] of Object.entries(files)) await Bun.write(join(dir, path), text)
      await git('add', '-A')
      await git('commit', '-qm', message)
    }
    const merge = (branch: string, n: number) =>
      git('merge', '--no-ff', '-qm', `Merge pull request #${n} from x/${branch}`, branch)

    await git('init', '-q', '-b', 'main')
    await commit('feat: first', { 'a.txt': '1' })
    await git('tag', 'v1.0.0')
    // Two pull requests branch here: the one adopting changesets, and one that lands later.
    await git('checkout', '-qb', 'adopt')
    await commit('ci: adopt changesets', { '.changeset/README.md': 'Notes go here.' })
    await git('checkout', '-q', 'main')
    await git('checkout', '-qb', 'late')
    await commit('feat: late commit', {
      'late.txt': '1',
      '.changeset/late.md': note('type: feature\narea: agent', 'Late work, with a note.'),
    })
    await git('checkout', '-q', 'main')
    // Merged to main while the adoption was still open.
    await commit('fix: side work', { 'side.txt': '1' })
    await merge('adopt', 2)
    await merge('late', 3)
    await git('tag', 'v1.1.0-beta.1')

    const notes = await $`bun ${script} v1.1.0-beta.1`.cwd(dir).quiet().text()
    expect(notes).toContain('side work')
    expect(notes).toContain('- **agent:** Late work, with a note. ([#3](')
    expect(notes).not.toContain('late commit')
    expect(notes).not.toContain('adopt changesets')
  })
})
