import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  assemble,
  BUNDLE,
  fingerprint,
  gitIn,
  legacyMigrations,
  migrationFolders,
  notesFor,
} from './nightly.ts'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const M = 'apps/panel/server/db/migrations'

/** A throwaway repository with dev holding two migration folders and their bundle. */
function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-'))
  dirs.push(dir)
  const git = gitIn(dir)
  const run = (...args: string[]) => {
    const r = git(args)
    if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.out}`)
    return r.out
  }
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  run('init', '-q', '-b', 'dev')
  run('config', 'user.name', 'Test')
  run('config', 'user.email', 'test@example.com')
  /** Stands in for bundle-migrations.ts: one line per migration folder, like its JSON array. */
  const bundle = () =>
    write(
      BUNDLE,
      readdirSync(join(dir, M))
        .sort()
        .map((f) => `${f},\n`)
        .join('') + ']\n',
    )
  write(`${M}/20261109123736_init/migration.sql`, 'create')
  write(`${M}/20261110090000_more/migration.sql`, 'more')
  bundle()
  write('README.md', 'one\ntwo\nthree\n')
  run('add', '-A')
  run('commit', '-qm', 'main')
  const main = run('rev-parse', 'HEAD')
  /** A branch off dev that writes `files`. */
  const branch = (name: string, files: Record<string, string>) => {
    run('checkout', '-q', '-b', name, main)
    for (const [p, t] of Object.entries(files)) write(p, t)
    // As `bun run db:generate` does, a new migration folder comes with a rebuilt bundle.
    if (Object.keys(files).some((p) => p.endsWith('/migration.sql'))) bundle()
    run('add', '-A')
    run('commit', '-qm', name)
    run('checkout', '-q', 'dev')
    return run('rev-parse', name)
  }
  return { git, run, main, branch, bundle }
}

describe('nightly', () => {
  it('reads migrations from paths', () => {
    const paths = [
      `${M}/0027_x.sql`,
      `${M}/meta/_journal.json`,
      'other/0028_y.sql',
      `${M}/20261218170003_api_keys/migration.sql`,
      `${M}/20261218170003_api_keys/snapshot.json`,
    ]
    expect(legacyMigrations(paths)).toEqual(['0027_x.sql'])
    expect(migrationFolders(paths)).toEqual(['20261218170003_api_keys'])
  })

  it('merges experiment pull requests in number order, skipping bad migrations and conflicts', () => {
    const r = repo()
    const c = (number: number, files: Record<string, string>) => ({
      number,
      title: `PR ${number}`,
      head: r.branch(`pr-${number}`, files),
      ref: `pr-${number}`,
    })
    const candidates = [
      c(12, { [`${M}/20261201000000_twelve/migration.sql`]: 'twelve', 'a.txt': 'a' }),
      // Changes a migration dev already has.
      c(13, { [`${M}/20261110090000_more/migration.sql`]: 'changed' }),
      // Still in Drizzle 0.x's layout.
      c(14, { [`${M}/0002_fourteen.sql`]: 'fourteen' }),
      // Adds its own folder alongside #12's: the bundles conflict, but both go in.
      c(17, { [`${M}/20261202000000_seventeen/migration.sql`]: 'seventeen' }),
      c(15, { 'README.md': 'one\nTWO\nthree\n' }),
      // Conflicts with #15 on the same line.
      c(16, { 'README.md': 'one\nzwei\nthree\n' }),
    ].reverse()
    const result = assemble(r.git, r.main, candidates, r.bundle)
    expect(result.included.map((p) => p.number)).toEqual([12, 15, 17])
    expect(result.skipped).toEqual([
      expect.objectContaining({
        number: 13,
        reason: 'changes migration 20261110090000_more, which dev already has',
      }),
      expect.objectContaining({
        number: 14,
        reason:
          "adds migration 0002_fourteen.sql in Drizzle 0.x's layout: merge dev, then run `bun run drizzle-kit up` in apps/panel",
      }),
      expect.objectContaining({
        number: 16,
        reason: "doesn't merge cleanly with dev and the pull requests before it",
      }),
    ])
    // The tree has #12, #15 and #17, a bundle with every folder, and no merge left half done.
    expect(r.run('status', '--porcelain')).toBe('')
    expect(r.run('show', `HEAD:${BUNDLE}`)).toBe(
      '20261109123736_init,\n20261110090000_more,\n20261201000000_twelve,\n20261202000000_seventeen,\n]',
    )
    expect(r.run('show', 'HEAD:README.md')).toBe('one\nTWO\nthree')
    expect(r.run('show', 'HEAD:a.txt')).toBe('a')
  })

  it('says which branch it measured from', () => {
    const r = repo()
    const head = r.branch('pr-9', { [`${M}/20261110090000_more/migration.sql`]: 'x' })
    const c = { number: 9, title: 'Nine', head, ref: 'pr-9' }
    expect(assemble(r.git, r.main, [c], r.bundle, 'main').skipped[0]!.reason).toBe(
      'changes migration 20261110090000_more, which main already has',
    )
  })

  it('works out the fingerprint', () => {
    expect(
      fingerprint('m', [
        { number: 9, head: 'b' },
        { number: 3, head: 'a' },
      ]),
    ).toBe('m 3:a 9:b')
  })

  it('writes notes the panel can read', () => {
    const notes = notesFor(
      '2026-12-18',
      '2027.1.4-nightly.20270112.4',
      'abcdef1234',
      'abcdef1234 12:x',
      {
        included: [{ number: 12, title: 'Twelve', head: 'x' }],
        skipped: [
          { number: 13, title: 'Thirteen', head: 'y', reason: "doesn't merge cleanly with dev" },
        ],
      },
      'teamflytower/flytower',
    )
    expect(notes).toContain('- [#12](https://github.com/teamflytower/flytower/pull/12) Twelve')
    expect(notes).toContain('`2027.1.4-nightly.20270112.4`: dev at abcdef1')
    expect(notes).toContain("Thirteen: doesn't merge cleanly with dev")
    const note = JSON.parse(notes.match(/<!-- flytower-build (\{.*\}) -->/)![1]!)
    expect(note.included[0].number).toBe(12)
    expect(note.skipped[0]).toEqual({
      number: 13,
      title: 'Thirteen',
      reason: "doesn't merge cleanly with dev",
    })
    expect(notes).toContain(`"fingerprint":${JSON.stringify('abcdef1234 12:x')}`)
  })
})
