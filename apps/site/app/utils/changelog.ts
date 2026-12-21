/** A release as the changelog page shows it. */
export interface ChangelogRelease {
  version: string
  date: string
  url: string
  beta: boolean
  body: string
}

/**
 * A milestone's wave name. Milestones were once named after versions ("1.4.0 Permissions and
 * native"); they are now just the theme ("Many machines").
 */
export function waveName(milestone: string): string {
  return milestone.replace(/^\d+\.\d+\.\d+\s+/, '').trim()
}

/** Milestones that are not waves: things with no target, such as "Future". */
const NOT_WAVES = new Set(['Future'])

/**
 * The waves a release belongs to, from the milestones of the issues and pull requests its notes
 * link to in this repository, most-linked first.
 */
export function wavesOf(body: string, milestoneOf: ReadonlyMap<number, string>): string[] {
  const counts = new Map<string, number>()
  const seen = new Set<number>()
  for (const m of body.matchAll(/github\.com\/teamflytower\/flytower\/(?:issues|pull)\/(\d+)/g)) {
    const n = Number(m[1])
    if (seen.has(n)) continue
    seen.add(n)
    const milestone = milestoneOf.get(n)
    if (!milestone) continue
    const wave = waveName(milestone)
    if (!wave || NOT_WAVES.has(wave)) continue
    counts.set(wave, (counts.get(wave) ?? 0) + 1)
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([w]) => w)
}

/** Releases grouped by the month they came out (UTC), newest first, e.g. "December 2026". */
export function groupByMonth<T extends { date: string }>(releases: T[]) {
  const sorted = [...releases].sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
  const groups: { key: string; label: string; releases: T[] }[] = []
  for (const r of sorted) {
    const d = new Date(r.date)
    const key = `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}`
    let group = groups.at(-1)
    if (group?.key !== key) {
      group = {
        key,
        label: d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
        releases: [],
      }
      groups.push(group)
    }
    group.releases.push(r)
  }
  return groups
}
