/**
 * Assembles the nightly build (#117): `dev` (#439), with every open pull request labelled
 * `experiment` merged in, in number order. Until `dev` exists the workflow builds `main` instead;
 * BASE names the branch checked out. A pull request is left out if it changes a migration the
 * base branch already has, adds one in Drizzle 0.x's old `NNNN_name.sql` layout, or doesn't merge cleanly.
 * Migrations in Drizzle v1's timestamped folders can't clash, so two pull requests that each
 * add one both go in: the generated migrations bundle, which both change, is rebuilt from the
 * merged folders rather than merged.
 *
 *   bun scripts/nightly.ts plan      # in a checkout of dev: merge, write nightly/ and outputs
 *   bun scripts/nightly.ts comment   # tell each left-out pull request why, once per head commit
 *
 * `plan` skips the night (output build=false) when there are no experiment pull requests, or
 * when the base branch and every pull request's head are as they were in the last nightly. It is
 * named after the next release (nextVersion in scripts/changeset.ts): `2027.1.4-nightly.20270112.7`. FORCE=true
 * builds anyway. Needs GH_TOKEN and GITHUB_REPOSITORY; writes to GITHUB_OUTPUT when set.
 */
import { appendFileSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { nextVersion } from './changeset.ts'

export const LABEL = 'experiment'
const MIGRATIONS = 'apps/panel/server/db/migrations'
/** Generated from the migration folders by apps/panel/scripts/bundle-migrations.ts. */
export const BUNDLE = 'apps/panel/server/db/migrations.gen.ts'
const OUT = 'nightly'

export interface Candidate {
  number: number
  title: string
  head: string
  /** What to merge: a ref holding the pull request's head. */
  ref: string
}

export interface Skipped {
  number: number
  title: string
  head: string
  reason: string
}

export interface Assembled {
  included: { number: number; title: string; head: string }[]
  skipped: Skipped[]
}

/** Runs git in `cwd`; returns its exit code and output rather than throwing. */
export type Git = (args: string[]) => { code: number; out: string }

export function gitIn(cwd: string): Git {
  return (args) => {
    const r = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' })
    return { code: r.exitCode, out: (r.stdout.toString() + r.stderr.toString()).trim() }
  }
}

/** Migrations among some paths written in Drizzle 0.x's layout (`NNNN_name.sql`, no folder). */
export function legacyMigrations(paths: string[]): string[] {
  return paths
    .filter((p) => p.startsWith(`${MIGRATIONS}/`))
    .map((p) => p.slice(MIGRATIONS.length + 1))
    .filter((p) => /^\d{4}_[^/]*\.sql$/.test(p))
}

/** Migration folders (Drizzle v1) whose `migration.sql` is among some paths. */
export function migrationFolders(paths: string[]): string[] {
  return paths
    .filter((p) => p.startsWith(`${MIGRATIONS}/`) && p.endsWith('/migration.sql'))
    .map((p) => p.slice(MIGRATIONS.length + 1, -'/migration.sql'.length))
}

/**
 * Merges each candidate into HEAD (the base branch) in turn. `base` is its commit, which each pull
 * request's migration changes are measured from. `bundle` rebuilds the migrations bundle from
 * the folders in the working tree: a merge whose only conflict is the bundle is finished with
 * a rebuilt one, and the bundle is rebuilt once more at the end.
 */
export function assemble(
  git: Git,
  base: string,
  candidates: Candidate[],
  bundle?: () => void,
  branch = 'dev',
): Assembled {
  const lines = (r: { out: string }) => r.out.split('\n').filter(Boolean)
  const changed = (ref: string, filter: string) =>
    lines(
      git(['diff', '--name-only', `--diff-filter=${filter}`, `${base}...${ref}`, '--', MIGRATIONS]),
    )
  const result: Assembled = { included: [], skipped: [] }
  for (const c of [...candidates].sort((a, b) => a.number - b.number)) {
    const skip = (reason: string) => result.skipped.push({ ...pick(c), reason })
    // Boxes on the nightly have already run the base branch's migrations, so one that changes
    // can't be run again, and their saved data would no longer match.
    const edited = migrationFolders(changed(c.ref, 'MDR'))[0]
    if (edited) {
      skip(`changes migration ${edited}, which ${branch} already has`)
      continue
    }
    const legacy = legacyMigrations(changed(c.ref, 'A'))[0]
    if (legacy) {
      skip(
        `adds migration ${legacy} in Drizzle 0.x's layout: merge ${branch}, then run \`bun run drizzle-kit up\` in apps/panel`,
      )
      continue
    }
    const merged = git([
      'merge',
      '--no-ff',
      '--no-edit',
      '-m',
      `Nightly: #${c.number} ${c.title}`,
      c.ref,
    ])
    if (merged.code !== 0 && bundle) {
      const conflicts = lines(git(['diff', '--name-only', '--diff-filter=U']))
      if (conflicts.length && conflicts.every((f) => f === BUNDLE)) {
        git(['checkout', '--ours', '--', BUNDLE])
        bundle()
        git(['add', BUNDLE])
        merged.code = git(['commit', '--no-edit']).code
      }
    }
    if (merged.code !== 0) {
      git(['merge', '--abort'])
      skip(
        result.included.length
          ? `doesn't merge cleanly with ${branch} and the pull requests before it`
          : `doesn't merge cleanly with ${branch}`,
      )
      continue
    }
    result.included.push(pick(c))
  }
  // A clean merge can still leave the bundle missing a folder another pull request added.
  if (bundle && result.included.length) {
    bundle()
    git(['add', BUNDLE])
    if (git(['diff', '--cached', '--quiet']).code !== 0)
      git(['commit', '-m', 'Nightly: rebuild the migrations bundle'])
  }
  return result
}

const pick = (c: Candidate) => ({ number: c.number, title: c.title, head: c.head })

/** What makes tonight's build the same as the last: the base branch and each pull request's head. */
export function fingerprint(base: string, candidates: { number: number; head: string }[]): string {
  return [
    base,
    ...[...candidates].sort((a, b) => a.number - b.number).map((c) => `${c.number}:${c.head}`),
  ].join(' ')
}

/** The release text: what's in it, what was left out, and a note for the panel. */
export function notesFor(
  date: string,
  version: string,
  head: string,
  print: string,
  a: Assembled,
  repo: string,
  branch = 'dev',
): string {
  const pr = (n: number) => `[#${n}](https://github.com/${repo}/pull/${n})`
  const note = {
    head,
    fingerprint: print,
    included: a.included,
    skipped: a.skipped.map(({ number, title, reason }) => ({ number, title, reason })),
  }
  return [
    `Nightly build of ${date}, version \`${version}\`: ${branch} at ${head.slice(0, 7)} with every open pull request labelled \`${LABEL}\`. **Not a release**: for trying upcoming features together.`,
    '',
    'Join it from System, Updates in the panel (switch on Experiments, then choose the Nightly channel). Leaving puts the panel database back as it was before joining.',
    '',
    '### In this build',
    ...(a.included.length
      ? a.included.map((p) => `- ${pr(p.number)} ${p.title}`)
      : [`- Nothing but ${branch}.`]),
    ...(a.skipped.length
      ? ['', '### Left out', ...a.skipped.map((p) => `- ${pr(p.number)} ${p.title}: ${p.reason}`)]
      : []),
    '',
    `<!-- flytower-build ${JSON.stringify(note)} -->`,
  ].join('\n')
}

// ---------------------------------------------------------------- GitHub, for the workflow

async function github<T>(path: string, init: RequestInit = {}): Promise<T> {
  const repo = process.env.GITHUB_REPOSITORY
  const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    ...init,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${process.env.GH_TOKEN}`,
      'user-agent': 'flytower-nightly',
      ...init.headers,
    },
  })
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path}: ${await res.text()}`)
  return (await res.json()) as T
}

interface Pull {
  number: number
  title: string
  labels: { name: string }[]
  head: { sha: string; repo: { full_name: string } | null }
}

function output(name: string, value: string) {
  const file = process.env.GITHUB_OUTPUT
  if (file) appendFileSync(file, `${name}=${value}\n`)
  console.log(`${name}=${value}`)
}

async function plan() {
  const repo = process.env.GITHUB_REPOSITORY!
  const branch = process.env.BASE || 'dev'
  const git = gitIn(process.cwd())
  const head = git(['rev-parse', 'HEAD']).out
  const pulls = (await github<Pull[]>('/pulls?state=open&per_page=100'))
    .filter((p) => p.labels.some((l) => l.name === LABEL))
    // Forks don't get built: their code isn't signed with the test-build key.
    .filter((p) => p.head.repo?.full_name === repo)
  if (!pulls.length && process.env.FORCE !== 'true') {
    console.log(`No open pull requests are labelled ${LABEL}; no nightly tonight.`)
    return output('build', 'false')
  }
  const print = fingerprint(
    head,
    pulls.map((p) => ({ number: p.number, head: p.head.sha })),
  )
  const releases =
    await github<{ tag_name: string; body: string | null }[]>('/releases?per_page=100')
  const last = releases
    .filter((r) => /^nightly-\d{4}-\d{2}-\d{2}$/.test(r.tag_name))
    .sort((a, b) => b.tag_name.localeCompare(a.tag_name))[0]
  if (
    last?.body?.includes(`"fingerprint":${JSON.stringify(print)}`) &&
    process.env.FORCE !== 'true'
  ) {
    console.log(`Nothing has changed since ${last.tag_name}; no nightly tonight.`)
    return output('build', 'false')
  }
  const candidates: Candidate[] = []
  for (const p of pulls) {
    const ref = `refs/nightly/${p.number}`
    const r = git(['fetch', '--no-tags', 'origin', `+refs/pull/${p.number}/head:${ref}`])
    if (r.code !== 0) throw new Error(`can't fetch #${p.number}: ${r.out}`)
    candidates.push({ number: p.number, title: p.title, head: p.head.sha, ref })
  }
  const assembled = assemble(
    git,
    head,
    candidates,
    () => {
      const r = Bun.spawnSync(['bun', 'apps/panel/scripts/bundle-migrations.ts'], {
        stdout: 'pipe',
        stderr: 'pipe',
      })
      if (r.exitCode !== 0) throw new Error(`can't rebuild the migrations bundle: ${r.stderr}`)
    },
    branch,
  )
  const date = new Date().toISOString().slice(0, 10)
  const version = `${nextVersion(git(['tag', '-l', 'v*']).out.split('\n'), new Date())}-nightly.${date.replaceAll('-', '')}.${process.env.GITHUB_RUN_NUMBER ?? '0'}`
  mkdirSync(OUT, { recursive: true })
  writeFileSync(
    join(OUT, 'notes.md'),
    notesFor(date, version, head, print, assembled, repo, branch),
  )
  writeFileSync(join(OUT, 'result.json'), JSON.stringify(assembled, null, 2))
  console.log(readFileSync(join(OUT, 'notes.md'), 'utf8'))
  output('build', 'true')
  output('version', version)
  output('tag', `nightly-${date}`)
}

/** Tells each left-out pull request why, unless it was already told for this head commit. */
async function comment() {
  const { skipped } = JSON.parse(readFileSync(join(OUT, 'result.json'), 'utf8')) as Assembled
  const branch = process.env.BASE || 'dev'
  for (const s of skipped) {
    const marker = `<!-- flytower-nightly-skip ${s.head} -->`
    const comments = await github<{ body: string }[]>(`/issues/${s.number}/comments?per_page=100`)
    if (comments.some((c) => c.body.includes(marker))) continue
    const body = [
      marker,
      `This pull request was left out of tonight's nightly build: it ${s.reason}.`,
      '',
      `Bring it up to date with ${branch} (and fix its migration, if that's the reason) and it goes back into the next nightly. Labelled \`${LABEL}\` pull requests are merged in number order.`,
      '',
      '---',
      '_Posted by the Nightly workflow_',
    ].join('\n')
    await github(`/issues/${s.number}/comments`, { method: 'POST', body: JSON.stringify({ body }) })
    console.log(`Told #${s.number} why it was left out.`)
  }
}

if (import.meta.main) {
  const mode = process.argv[2]
  if (mode === 'plan') await plan()
  else if (mode === 'comment') await comment()
  else {
    console.error('usage: bun scripts/nightly.ts plan|comment')
    process.exit(2)
  }
}
