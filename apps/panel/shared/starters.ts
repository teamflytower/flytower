import { z } from 'zod'
import { ServerSpec } from './spec'

/**
 * A starter: a server spec without the parts that belong to one server (`PER_SERVER`)
 * and without a Minecraft version, which the wizard picks as the newest one everything in it
 * supports. Built-in starters are YAML files in server/starters, reviewed like any code.
 */
export const PER_SERVER = ['name', 'displayName', 'port', 'hostname', 'public'] as const

export const StarterSpec = ServerSpec.omit({
  name: true,
  displayName: true,
  port: true,
  hostname: true,
  public: true,
})
  .extend({
    loader: ServerSpec.shape.loader.partial({ minecraft: true, version: true }),
  })
  .strict()

/** Icons a starter may use; each is in the client bundle (nuxt.config.ts). */
export const STARTER_ICONS = [
  'i-lucide-box',
  'i-lucide-bookmark',
  'i-lucide-trees',
  'i-lucide-zap',
  'i-lucide-blocks',
  'i-lucide-users',
  'i-lucide-cpu',
  'i-lucide-swords',
  'i-lucide-castle',
  'i-lucide-map',
  'i-lucide-pickaxe',
  'i-lucide-sparkles',
] as const

export const Starter = z
  .object({
    title: z.string().trim().min(1).max(40),
    description: z.string().trim().min(1).max(80),
    icon: z.enum(STARTER_ICONS).default('i-lucide-box'),
    spec: StarterSpec,
  })
  .strict()

export type Starter = z.output<typeof Starter>
export type StarterSpec = z.output<typeof StarterSpec>

/** A starter as the Start page lists it. */
export interface StarterSummary {
  id: string
  title: string
  description: string
  icon: string
  loader: LoaderId
  memoryMb: number | null
  /** How many mods, plugins and datapacks it comes with. */
  content: number
  /** Saved on this panel, rather than built in. */
  mine: boolean
}

type LoaderId = StarterSpec['loader']['type']

export function summarise(id: string, s: Starter, mine = false): StarterSummary {
  return {
    id,
    title: s.title,
    description: s.description,
    icon: s.icon,
    loader: s.spec.loader.type,
    memoryMb: s.spec.memory ?? null,
    content: s.spec.content.length,
    mine,
  }
}

/** Saved starters' ids: `saved-` and eight letters or digits. */
export const SAVED_ID = /^saved-[a-z0-9]{8}$/

/** Ids are file names: lowercase words joined by hyphens. `blank` is taken by the wizard. */
export const STARTER_ID = /^(?!blank$)[a-z][a-z0-9-]{1,40}$/
