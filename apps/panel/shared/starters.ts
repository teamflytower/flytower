import { z } from 'zod'
import { ServerSpec } from './spec'

/**
 * A starter: a server spec without the parts that belong to one server (name, port, address)
 * and without a Minecraft version, which the wizard picks as the newest one everything in it
 * supports. Built-in starters are YAML files in server/starters, reviewed like any code.
 */
export const StarterSpec = ServerSpec.omit({ name: true, port: true, hostname: true })
  .extend({
    loader: ServerSpec.shape.loader.partial({ minecraft: true, version: true }),
  })
  .strict()

export const Starter = z
  .object({
    title: z.string().trim().min(1).max(40),
    description: z.string().trim().min(1).max(80),
    icon: z
      .string()
      .regex(/^i-lucide-[a-z0-9-]+$/)
      .default('i-lucide-box'),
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
}

type LoaderId = StarterSpec['loader']['type']

export function summarise(id: string, s: Starter): StarterSummary {
  return {
    id,
    title: s.title,
    description: s.description,
    icon: s.icon,
    loader: s.spec.loader.type,
    memoryMb: s.spec.memory ?? null,
    content: s.spec.content.length,
  }
}

/** Ids are file names: lowercase words joined by hyphens. `blank` is taken by the wizard. */
export const STARTER_ID = /^(?!blank$)[a-z][a-z0-9-]{1,40}$/
