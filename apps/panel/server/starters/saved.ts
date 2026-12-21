/**
 * Starters saved on this panel (#453): from a server's Settings, or uploaded as YAML from
 * another panel. Kept as YAML in the settings table, so they read back exactly as saved.
 */
import { compactSpec, mbToMemory, type ServerSpec } from '../../shared/spec'
import {
  PER_SERVER,
  SAVED_ID,
  Starter,
  summarise,
  type StarterSummary,
} from '../../shared/starters'
import type { DbOrTx } from '../db'
import { getSetting, setSetting, type SavedStarterRow } from '../settings'
import { parseStarter } from './load'

/** At most this many, so the Start page stays a page. */
export const MAX_SAVED = 50

/** A server's spec as a starter: same loader, version, settings and content, no identity. */
export function starterFromSpec(spec: ServerSpec, title: string, description: string): Starter {
  const out = compactSpec(spec) as Record<string, unknown>
  for (const key of PER_SERVER) delete out[key]
  return Starter.parse({ title, description, icon: 'i-lucide-bookmark', spec: out })
}

/** A starter as someone would write it: defaults left out, memory as "4G". */
export function starterYaml(starter: Starter): string {
  const { spec, ...meta } = starter
  const out: Record<string, unknown> = { ...spec }
  delete out.game
  if (spec.memory !== undefined) out.memory = mbToMemory(spec.memory)
  if (!Object.keys(spec.properties).length) delete out.properties
  if (!spec.content.length) delete out.content
  const text = Bun.YAML.stringify({ ...meta, spec: out }, null, 2)
  return text.endsWith('\n') ? text : `${text}\n`
}

export class SavedStarters {
  constructor(private readonly db: DbOrTx) {}

  private rows(): SavedStarterRow[] {
    return getSetting(this.db, 'starters.saved') ?? []
  }

  /** A saved starter, or undefined (also for one that no longer parses). */
  get(id: string): Starter | undefined {
    const row = this.rows().find((r) => r.id === id)
    if (!row) return undefined
    const parsed = parseStarter(row.yaml)
    return parsed.ok ? parsed.starter : undefined
  }

  yaml(id: string): string | undefined {
    return this.rows().find((r) => r.id === id)?.yaml
  }

  /** Newest first. */
  list(): StarterSummary[] {
    return this.rows()
      .toReversed()
      .flatMap((r) => {
        const parsed = parseStarter(r.yaml)
        return parsed.ok ? [summarise(r.id, parsed.starter, true)] : []
      })
  }

  add(starter: Starter): string {
    const rows = this.rows()
    // Only the ones that still read count: one that doesn't isn't listed, so can't be deleted.
    if (rows.filter((r) => parseStarter(r.yaml).ok).length >= MAX_SAVED) {
      throw new Error(`There are already ${MAX_SAVED} saved starters. Delete one first.`)
    }
    const id = `saved-${randomId()}`
    rows.push({ id, yaml: starterYaml(starter), savedAt: new Date().toISOString() })
    setSetting(this.db, 'starters.saved', rows)
    return id
  }

  /** New title and description; false when there's no such starter. */
  rename(id: string, title: string, description: string): boolean {
    const rows = this.rows()
    const row = rows.find((r) => r.id === id)
    const current = row && this.get(id)
    if (!row || !current) return false
    row.yaml = starterYaml(Starter.parse({ ...current, title, description }))
    setSetting(this.db, 'starters.saved', rows)
    return true
  }

  remove(id: string): boolean {
    const rows = this.rows()
    const left = rows.filter((r) => r.id !== id)
    if (left.length === rows.length) return false
    setSetting(this.db, 'starters.saved', left)
    return true
  }
}

function randomId(): string {
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789'
  const id = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => abc[b % 36]).join('')
  if (!SAVED_ID.test(`saved-${id}`)) throw new Error('bad id')
  return id
}
