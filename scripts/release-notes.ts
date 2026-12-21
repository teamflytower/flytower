/**
 * Prints Markdown release notes between two refs.
 *
 *   bun scripts/release-notes.ts v0.1.0 [previous-tag] [--json CHANGES.json]
 *
 * A stable release starts from the last stable tag, so it covers its betas too.
 * A written summary in .github/release-notes/<version>.md, if there is one, goes first.
 * Then the changesets added in the range (.changeset/*.md, see scripts/changeset.ts),
 * grouped by type. Breaking changes lead, as "Before you update", ahead of the summary.
 *
 * With --json, the same changesets also go to that file (CHANGES.json, a release asset listed
 * in the signed SHA256SUMS), which the panel reads to show breaking notes before updating.
 *
 * Work from before changesets (commits that came before the first one) is listed from its
 * Conventional Commit messages instead, in the same sections. A squash merge whose message
 * lists the branch's commits (GitHub's "* feat: ..." lines) is split back into those
 * commits. Commits that still aren't Conventional Commits are listed under "Other changes".
 */
import { $ } from 'bun'
import {
  changesetsBetween,
  noteText,
  pullRequestFor,
  type ChangeType,
  type ChangesFile,
} from './changeset'

const REPO = 'https://github.com/teamflytower/flytower'
const args = process.argv.slice(2)
const jsonAt = args.indexOf('--json')
const jsonPath = jsonAt >= 0 ? args.splice(jsonAt, 2)[1] : undefined
const [to = 'HEAD', fromArg] = args

// A stable release lists everything since the last stable one, betas included.
const stable = /^v?\d+\.\d+\.\d+$/.test(to)
const exclude = stable ? ['--exclude', 'v*-*'] : []
const describe = async (match: string) =>
  (
    await $`git describe --tags --abbrev=0 --match ${match} ${exclude} ${to}^`
      .nothrow()
      .quiet()
      .text()
  ).trim()
// A pre-release lists what's new since the last release of any kind. (The native-* tags of
// 1.2 to 1.4 aren't matched, so they never count as the previous release.)
let previous = fromArg ?? ''
if (!previous) previous = await describe('v*')

// Work merged to main before changesets arrived is listed from its commit messages; after that,
// the changesets say what's new. The cut-off is main's history just before the merge that
// brought in the first changeset (.changeset/README.md), so pull requests merged while that
// one was open still count as older work, and a later pull request that branched earlier
// isn't listed twice.
const adoption = (
  await $`git log ${to} --diff-filter=A --format=%H --reverse -- .changeset/README.md`
    .nothrow()
    .quiet()
    .text()
)
  .trim()
  .split('\n')[0]
const adoptedBefore =
  !!adoption &&
  !!previous &&
  (await $`git merge-base --is-ancestor ${adoption} ${previous}`.nothrow().quiet()).exitCode === 0
async function cutOff(): Promise<string> {
  if (!adoption) return to
  const lines = async (cmd: ReturnType<typeof $>) =>
    (await cmd.quiet().text()).split('\n').filter(Boolean)
  const descendants = new Set(await lines($`git rev-list --ancestry-path ${`${adoption}..${to}`}`))
  descendants.add(adoption)
  // Main's own line, newest first: the oldest commit on it that contains the adoption.
  const mainLine = await lines($`git rev-list --first-parent ${to}`)
  const arrival = mainLine.findLast((c) => descendants.has(c)) ?? adoption
  return `${arrival}^`
}
const legacyTo = await cutOff()
const range = previous ? `${previous}..${legacyTo}` : legacyTo
const raw = adoptedBefore
  ? ''
  : await $`git log ${range} --format=%H%x1f%s%x1f%b%x1e`.nothrow().quiet().text()

const changesets = await changesetsBetween(previous, to)
for (const c of changesets) c.pr = await pullRequestFor(c.path, to)

interface Commit {
  hash: string
  type: string
  scope: string | null
  subject: string
  issues: string[]
  breaking: boolean
}

function parse(raw: string): Commit[] {
  return raw
    .split('\x1e')
    .map((r) => r.trim())
    .filter(Boolean)
    .flatMap((record) => {
      const [hash = '', subjectLine = '', body = ''] = record.split('\x1f')
      if (/^Merge (branch|pull request|remote-tracking)/.test(subjectLine)) return []
      const issues = [
        ...new Set([...body.matchAll(/(?:Closes|Fixes|Refs) #(\d+)/gi)].map((x) => x[1]!)),
      ]
      const squashed = [...body.matchAll(/^\* (\w+(?:\([^)]+\))?!?: .+)$/gm)].map((x) => x[1]!)
      const lines = squashed.length ? squashed : [subjectLine]
      return lines.map((line) => {
        const m = line.match(CONVENTIONAL)
        return {
          hash,
          type: m?.[1] ?? '',
          scope: m?.[2] ?? null,
          subject: m?.[4] ?? line,
          issues,
          breaking: !!m?.[3] || /BREAKING CHANGE/.test(body),
        }
      })
    })
}

const CONVENTIONAL = /^(\w+)(?:\(([^)]+)\))?(!)?: (.+)$/

// Each section: its title, the changeset type it lists (internal ones are left out), and the
// commits it lists.
const sections: [string, ChangeType | null, (c: Commit) => boolean][] = [
  ['Before you update', 'breaking', (c) => c.breaking],
  ['Features', 'feature', (c) => c.type === 'feat'],
  ['Fixes', 'fix', (c) => c.type === 'fix'],
  ['Performance', 'performance', (c) => c.type === 'perf'],
  ['Docs', null, (c) => c.type === 'docs'],
  // Every other Conventional Commit type (chore, ci, refactor, test, revert…), so none drop out.
  ['Other', null, (c) => c.type !== ''],
  ['Other changes', null, () => true],
]

const commits = parse(raw)
const used = new Set<Commit>()
const out: string[] = []
const summary = Bun.file(`.github/release-notes/${to.replace(/^(v|native-)/, '')}.md`)
const link = (kind: 'issues' | 'pull', n: number) => `[#${n}](${REPO}/${kind}/${n})`
for (const [title, type, match] of sections) {
  // The summary follows "Before you update", so anything to do first is read first.
  if (type === 'feature' && (await summary.exists())) out.push((await summary.text()).trim(), '')
  const notes = changesets.filter((c) => c.type === type)
  const list = commits.filter((c) => match(c) && !used.has(c))
  if (!notes.length && !list.length) continue
  out.push(`### ${title}`, '')
  for (const n of notes) {
    const refs = [
      ...n.issues.map((i) => link('issues', i)),
      ...(n.pr && !n.issues.includes(n.pr) ? [link('pull', n.pr)] : []),
    ].join(', ')
    out.push(`- **${n.area}:** ${noteText(n)}${refs ? ` (${refs})` : ''}`)
  }
  for (const c of list) {
    used.add(c)
    const scope = c.scope ? `**${c.scope}:** ` : ''
    const refs = c.issues.map((n) => `[#${n}](${REPO}/issues/${n})`).join(', ')
    out.push(
      `- ${scope}${c.subject} ([${c.hash.slice(0, 7)}](${REPO}/commit/${c.hash}))${refs ? ` · ${refs}` : ''}`,
    )
  }
  out.push('')
}
if (previous) out.push(`**Full diff:** ${REPO}/compare/${previous}...${to}`)
console.log(out.join('\n'))

if (jsonPath) {
  // Every changeset, internal ones too; the panel picks out what it needs (breaking notes).
  const file: ChangesFile = {
    version: to.replace(/^v/, ''),
    previous: previous ? previous.replace(/^v/, '') : null,
    changes: changesets.map((c) => ({
      type: c.type,
      area: c.area,
      text: c.text,
      upgrade: c.upgrade ?? null,
      issues: c.issues,
      pr: c.pr ?? null,
    })),
  }
  await Bun.write(jsonPath, `${JSON.stringify(file, null, 2)}\n`)
}
