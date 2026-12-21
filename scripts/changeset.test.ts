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
  noteText,
  worthReleasing,
  parseChangeset,
  protocolVersion,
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

  it('needs "To update:" steps on a breaking change', () => {
    expect(() => parseChangeset('x.md', note('type: breaking\narea: agent'))).toThrow(
      'paragraph starting "To update:"',
    )
    // Inside a sentence doesn't count: it must start a paragraph.
    expect(() =>
      parseChangeset('x.md', note('type: breaking\narea: agent', 'Old. To update: run it.')),
    ).toThrow('To update:')
    expect(() =>
      parseChangeset('x.md', note('type: breaking\narea: agent', 'Old.\n\nTo update:')),
    ).toThrow('say what to do')
    expect(() =>
      parseChangeset('x.md', note('type: fix\narea: agent', 'A.\n\nTo update: x\n\nTo update: y')),
    ).toThrow('one "To update:"')
  })

  it('keeps the steps apart from the note', () => {
    const c = parseChangeset(
      '.changeset/c.md',
      note(
        'type: breaking\narea: installer',
        'The installer needs\nBun 1.3.\n\n**To update:** run\n`flytower update` twice.',
      ),
    )
    expect(c.text).toBe('The installer needs Bun 1.3.')
    expect(c.upgrade).toBe('run `flytower update` twice.')
    expect(noteText(c)).toBe(
      'The installer needs Bun 1.3. **To update:** run `flytower update` twice.',
    )
    expect(parseChangeset('.changeset/c.md', formatChangeset(c))).toMatchObject(c)
    // Optional on other types.
    expect(parseChangeset('y.md', note('type: fix\narea: panel')).upgrade).toBeUndefined()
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

  it('needs a higher PROTOCOL_VERSION for a breaking protocol change', () => {
    const breaking = {
      path: '.changeset/p.md',
      source: note('type: breaking\narea: protocol', 'Frames changed.\n\nTo update: update both.'),
    }
    const same = checkPullRequest([code, breaking], false, { base: 2, head: 2 })
    expect(same.ok).toBe(false)
    expect(same.messages[0]).toContain('raise PROTOCOL_VERSION')
    expect(checkPullRequest([code, breaking], false, { base: 2, head: 3 }).ok).toBe(true)
    expect(checkPullRequest([code, breaking], false, {}).ok).toBe(false)
    // Rewording a note that was already a breaking protocol note asks for nothing more.
    expect(
      checkPullRequest([{ ...breaking, wasBreakingProtocol: true }], false, { base: 3, head: 3 })
        .ok,
    ).toBe(true)
    // Breaking changes elsewhere don't touch the protocol version.
    const agent = { ...breaking, source: breaking.source.replace('protocol', 'agent') }
    expect(checkPullRequest([code, agent], false, { base: 2, head: 2 }).ok).toBe(true)
  })

  it('checks an existing note turned into a breaking protocol change', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'changesets-'))
    const script = join(import.meta.dir, 'changeset.ts')
    const git = (...args: string[]) =>
      $`git -c user.name=T -c user.email=t@example.com ${args}`.cwd(dir).quiet()
    const envelope = (v: number) => `export const PROTOCOL_VERSION = ${v}\n`
    const write = (path: string, text: string) => Bun.write(join(dir, path), text)

    await git('init', '-q', '-b', 'main')
    await write('packages/protocol/src/envelope.ts', envelope(1))
    await write('.changeset/old.md', note('type: fix\narea: agent'))
    await write(
      '.changeset/proto.md',
      note('type: breaking\narea: protocol', 'A.\n\nTo update: b.'),
    )
    await git('add', '-A')
    await git('commit', '-qm', 'base')
    await git('tag', 'base')
    const check = () => $`bun ${script} check base`.cwd(dir).nothrow().quiet()

    // fix/agent edited into breaking/protocol: the version must go up.
    await write('.changeset/old.md', note('type: breaking\narea: protocol', 'A.\n\nTo update: b.'))
    await git('commit', '-qam', 'edit')
    const edited = await check()
    expect(edited.exitCode).toBe(1)
    expect(edited.stdout.toString()).toContain('.changeset/old.md: a breaking protocol change')
    await write('packages/protocol/src/envelope.ts', envelope(2))
    await git('commit', '-qam', 'raise')
    expect((await check()).exitCode).toBe(0)

    // Rewording a note that was already breaking/protocol needs no raise.
    await git('reset', '-q', '--hard', 'base')
    await write(
      '.changeset/proto.md',
      note('type: breaking\narea: protocol', 'A!\n\nTo update: b.'),
    )
    await git('commit', '-qam', 'reword')
    expect((await check()).exitCode).toBe(0)
  })

  it('reads PROTOCOL_VERSION', () => {
    expect(protocolVersion('/** x */\nexport const PROTOCOL_VERSION = 4\n')).toBe(4)
    expect(protocolVersion('export const OTHER = 1')).toBeUndefined()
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
  const dec = new Date('2026-12-21T12:00:00Z')

  it('starts each month at 1', () => {
    expect(nextVersion(['v1.4.3', 'v1.6.0-beta.3'], dec)).toBe('2026.12.1')
    expect(nextVersion(['v2026.12.4'], new Date('2027-01-01T00:00:00Z'))).toBe('2027.1.1')
  })

  it("counts that month's releases only", () => {
    const tags = ['v2026.12.1', 'v2026.12.2', 'v2026.11.7', 'v2026.12.3-nightly.1', 'v2026.120.1']
    expect(nextVersion(tags, dec)).toBe('2026.12.3')
    expect(nextVersion(['v2026.12.9', 'v2026.12.10'], dec)).toBe('2026.12.11')
  })

  it('uses the month in UTC', () => {
    expect(nextVersion([], new Date('2026-12-31T23:30:00-02:00'))).toBe('2027.1.1')
  })

  it('releases only when something people notice changed', () => {
    expect(worthReleasing([])).toBe(false)
    expect(worthReleasing(['internal', 'internal'])).toBe(false)
    expect(worthReleasing(['internal', 'fix'])).toBe(true)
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
        'Needs Java 25.\n\nTo update: update Java first.',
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
          text: 'Needs Java 25.',
          upgrade: 'update Java first.',
          issues: [],
          pr: null,
        },
        {
          type: 'feature',
          area: 'panel',
          text: 'Maps load faster.',
          upgrade: null,
          issues: [12],
          pr: null,
        },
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
