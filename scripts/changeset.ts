/**
 * Changesets: one small Markdown note per user-facing change, added in the pull request that
 * makes it. Releases build their notes from the notes added since the previous tag
 * (scripts/release-notes.ts), so there is nothing to delete or bump after a release.
 *
 *   bun run changeset                      ask for the type, area and text, then write the note
 *   bun run changeset --type fix --area panel --issue 12 --message "…"
 *   bun scripts/changeset.ts check <base>  the pull request check (CI)
 *   bun scripts/changeset.ts next          the version a release made now would get (YEAR.MONTH.N)
 *   bun scripts/changeset.ts pending [ref] [released]
 *                                     "true" if ref has notes worth releasing since the last release
 *                                     (the newest release tag in released's history, default ref)
 *
 * A note looks like this (see .changeset/README.md):
 *
 *   ---
 *   type: feature
 *   area: panel
 *   issue: 279
 *   ---
 *   Off-site backups can be **encrypted on the box** before upload.
 */
import { $ } from 'bun'

export const DIR = '.changeset'

export const TYPES = ['breaking', 'feature', 'fix', 'performance', 'internal'] as const
export type ChangeType = (typeof TYPES)[number]

export const AREAS = [
  'panel',
  'agent',
  'installer',
  'router',
  'providers',
  'protocol',
  'website',
  'docs',
] as const

export interface Changeset {
  /** Path in the repository, e.g. .changeset/279-encrypted-backups.md */
  path: string
  type: ChangeType
  area: string
  issues: number[]
  /** The note, on one line. */
  text: string
  /** The pull request that added it, when the release notes looked it up. */
  pr?: number
}

/** Whether a path is a changeset note (and not the folder's README). */
export function isChangeset(path: string): boolean {
  return (
    path.startsWith(`${DIR}/`) &&
    path.endsWith('.md') &&
    !path.slice(DIR.length + 1).includes('/') &&
    path !== `${DIR}/README.md`
  )
}

/** Reads a note. Throws a message that says what to fix. */
export function parseChangeset(path: string, source: string): Changeset {
  const m = source.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)
  if (!m) throw new Error(`${path}: start with a --- block holding type and area`)
  const fields = new Map<string, string>()
  for (const line of m[1]!.split('\n')) {
    if (!line.trim()) continue
    const kv = line.match(/^(\w+):\s*(.*)$/)
    if (!kv) throw new Error(`${path}: can't read "${line}" (write key: value)`)
    fields.set(kv[1]!, kv[2]!.trim().replace(/^["']|["']$/g, ''))
  }
  for (const key of fields.keys()) {
    if (!['type', 'area', 'issue'].includes(key)) throw new Error(`${path}: unknown key "${key}"`)
  }
  const type = fields.get('type') as ChangeType | undefined
  if (!type || !TYPES.includes(type)) {
    throw new Error(`${path}: type must be one of ${TYPES.join(', ')}`)
  }
  const area = fields.get('area') ?? ''
  if (!(AREAS as readonly string[]).includes(area)) {
    throw new Error(`${path}: area must be one of ${AREAS.join(', ')}`)
  }
  const issues = (fields.get('issue') ?? '')
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((s) => {
      const n = Number(s.replace(/^#/, ''))
      if (!Number.isInteger(n) || n <= 0) throw new Error(`${path}: issue "${s}" isn't a number`)
      return n
    })
  const text = m[2]!.trim().replace(/\s*\n\s*/g, ' ')
  if (!text) throw new Error(`${path}: write a sentence or two below the --- block`)
  return { path, type, area, issues, text }
}

/** Writes a note's file content. */
export function formatChangeset(c: Pick<Changeset, 'type' | 'area' | 'issues' | 'text'>): string {
  const issue = c.issues.length ? `issue: ${c.issues.join(', ')}\n` : ''
  return `---\ntype: ${c.type}\narea: ${c.area}\n${issue}---\n\n${c.text.trim()}\n`
}

/** A file name from the issue and the first few words, e.g. 279-off-site-backups-can.md */
export function fileName(c: Pick<Changeset, 'issues' | 'text'>, taken: (name: string) => boolean) {
  const words = c.text
    .toLowerCase()
    .replace(/[`*_[\]()]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, 5)
    .join('-')
  const base = [c.issues[0], words || 'change'].filter(Boolean).join('-')
  let name = `${base}.md`
  for (let i = 2; taken(name); i++) name = `${base}-${i}.md`
  return name
}

// --- The pull request check -------------------------------------------------------------

/**
 * Paths a pull request can change without a note: they can't change what people install or
 * see. (Website and docs changes are user-facing, but they ship on their own, not in a
 * release.)
 */
const EXEMPT = [
  /^\.github\//,
  /^docs\//,
  /^[^/]+\.md$/,
  /^scripts\/.*\.test\.ts$/,
  /^tests\//,
  /^apps\/panel\/test\//,
  /^apps\/site\//,
  /^LICENSE$/,
]

export interface CheckResult {
  ok: boolean
  /** One line per problem, or why the check passed. */
  messages: string[]
}

/**
 * Decides the check from the files a pull request changes (with each note's content) and
 * whether it carries the no-changeset label.
 */
export function checkPullRequest(
  changed: { path: string; source: string | null }[],
  labelled: boolean,
): CheckResult {
  const errors: string[] = []
  let notes = 0
  for (const f of changed) {
    if (!isChangeset(f.path) || f.source === null) continue
    try {
      parseChangeset(f.path, f.source)
      notes++
    } catch (e) {
      errors.push((e as Error).message)
    }
  }
  if (errors.length) return { ok: false, messages: errors }
  if (notes) return { ok: true, messages: [`${notes} changeset${notes > 1 ? 's' : ''}, all valid`] }
  if (labelled) return { ok: true, messages: ['No changeset: the pull request has no-changeset'] }
  const product = changed.filter((f) => !EXEMPT.some((r) => r.test(f.path)))
  if (!product.length) return { ok: true, messages: ['No changeset needed for these paths'] }
  return {
    ok: false,
    messages: [
      'Add a changeset: `bun run changeset` writes one (see .changeset/README.md).',
      'If nothing here is worth a line in the release notes, add the no-changeset label instead.',
    ],
  }
}

// --- Versions ---------------------------------------------------------------------------

/**
 * The version the next release takes: YEAR.MONTH.N, where N counts that month's releases
 * from 1 (2026.12.1, 2026.12.2, then 2027.1.1). The month is the build's, in UTC. Always
 * three numbers, so every comparator that read 1.x versions reads these too, and ranks them
 * above any 1.x release.
 */
export function nextVersion(tags: string[], now: Date): string {
  const year = now.getUTCFullYear()
  const month = now.getUTCMonth() + 1
  const prefix = `${year}.${month}.`
  let last = 0
  for (const t of tags) {
    const v = t.trim().replace(/^v/, '')
    if (!v.startsWith(prefix)) continue
    const n = v.slice(prefix.length)
    if (/^\d+$/.test(n)) last = Math.max(last, Number(n))
  }
  return `${prefix}${last + 1}`
}

/** Whether the notes since the last release hold anything people would notice. */
export function worthReleasing(types: ChangeType[]): boolean {
  return types.some((t) => t !== 'internal')
}

// --- Reading notes from git -------------------------------------------------------------

/** The notes added between two refs (`from` empty: everything up to `to`), as of `to`. */
export async function changesetsBetween(from: string, to: string): Promise<Changeset[]> {
  const range = from ? `${from}..${to}` : to
  const added = (
    await $`git log ${range} --diff-filter=A --name-only --format= -- ${DIR}`.quiet().text()
  )
    .split('\n')
    .map((s) => s.trim())
    .filter(isChangeset)
  const out: Changeset[] = []
  for (const path of [...new Set(added)].sort()) {
    // Read it as it stands at `to`: a later fix to the wording counts, a removed note doesn't.
    const shown = await $`git show ${`${to}:${path}`}`.nothrow().quiet()
    if (shown.exitCode !== 0) continue
    out.push(parseChangeset(path, shown.text()))
  }
  return out
}

/** The pull request whose merge brought `path` into `to`, from GitHub's merge commit message. */
export async function pullRequestFor(path: string, to: string): Promise<number | undefined> {
  const commit = (await $`git log ${to} --diff-filter=A --format=%H -- ${path}`.quiet().text())
    .trim()
    .split('\n')
    .pop()
  if (!commit) return undefined
  const merges = (
    await $`git log --merges --ancestry-path --format=%s ${`${commit}..${to}`}`
      .nothrow()
      .quiet()
      .text()
  )
    .split('\n')
    .map((s) => s.match(/^Merge pull request #(\d+)/)?.[1])
    .filter(Boolean)
  const oldest = merges.pop()
  return oldest ? Number(oldest) : undefined
}

// --- Command line -----------------------------------------------------------------------

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}

function ask(name: string, question: string, choices?: readonly string[]): string {
  const hint = choices ? ` (${choices.join(', ')})` : ''
  for (;;) {
    const raw = prompt(`${question}${hint}:`)
    // No terminal to ask on (a script, a hook, CI): say which flag is missing.
    if (raw === null) throw new Error(`pass --${name}`)
    const answer = raw.trim()
    if (name === 'issue' || (answer && (!choices || choices.includes(answer)))) return answer
  }
}

async function create(args: string[]) {
  const type = (flag(args, 'type') ?? ask('type', 'Type', TYPES)) as ChangeType
  const area = flag(args, 'area') ?? ask('area', 'Area', AREAS)
  const issue =
    flag(args, 'issue') ?? (flag(args, 'message') ? '' : ask('issue', 'Issue number, if any'))
  const text = flag(args, 'message') ?? ask('message', 'What changed, for people running Flytower')
  // Parse what was given, so a bad type, area or issue fails here rather than in CI.
  const draft = `---\ntype: ${type}\narea: ${area}\n${issue ? `issue: ${issue}\n` : ''}---\n${text}\n`
  const parsed = parseChangeset(`${DIR}/new.md`, draft)
  const existing = new Set(new Bun.Glob('*.md').scanSync(DIR))
  const name = fileName(parsed, (n) => existing.has(n))
  await Bun.write(`${DIR}/${name}`, formatChangeset(parsed))
  console.log(`Wrote ${DIR}/${name}`)
}

async function check(args: string[]) {
  const base = args[0]
  if (!base) throw new Error('usage: changeset.ts check <base ref>')
  const labels: string[] = JSON.parse(process.env.PR_LABELS || '[]')
  const names = (await $`git diff --name-only --diff-filter=AMR ${`${base}...HEAD`}`.quiet().text())
    .split('\n')
    .filter(Boolean)
  const changed = await Promise.all(
    names.map(async (path) => ({
      path,
      source: isChangeset(path) ? await Bun.file(path).text() : null,
    })),
  )
  const result = checkPullRequest(changed, labels.includes('no-changeset'))
  for (const m of result.messages) console.log(result.ok ? m : `::error::${m}`)
  if (!result.ok) process.exit(1)
}

async function next() {
  const tags = (await $`git tag -l ${'v*'}`.quiet().text()).split('\n')
  console.log(nextVersion(tags, new Date()))
}

/** The last full release before `to`: betas, test builds and native builds don't count. */
async function lastRelease(to: string): Promise<string> {
  return (
    await $`git describe --tags --abbrev=0 --match ${'v*'} --exclude ${'v*-*'} ${to}`
      .nothrow()
      .quiet()
      .text()
  ).trim()
}

/**
 * Prints "true" when `to` (default HEAD) has notes worth releasing since the last release,
 * else "false" and why. The Release workflow runs this after each merge to main.
 */
async function pending(args: string[]) {
  const to = args[0] ?? 'HEAD'
  // Releases are tagged on main's merge commits, which dev never gets, so on dev pass
  // origin/main as the second argument to find the last release.
  const from = await lastRelease(args[1] ?? to)
  const notes = await changesetsBetween(from, to)
  if (worthReleasing(notes.map((n) => n.type))) {
    console.error(`${notes.length} changesets since ${from || 'the start'}`)
    console.log('true')
  } else {
    console.error(
      `Nothing to release since ${from || 'the start'}: no changesets, or only internal ones`,
    )
    console.log('false')
  }
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2)
  try {
    if (command === 'check') await check(rest)
    else if (command === 'next') await next()
    else if (command === 'pending') await pending(rest)
    else await create(command === 'new' ? rest : process.argv.slice(2))
  } catch (e) {
    console.error((e as Error).message)
    process.exit(1)
  }
}
