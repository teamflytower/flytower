import { z } from 'zod'

/**
 * Opt-in telemetry (#406): everything a panel may send to Flytower, field by field. Off unless
 * the panel's owner switches it on. Adding or changing a field here is a public pull request
 * and a change to docs/telemetry.md, which lists every field; the platform validates what it
 * receives against the same shapes.
 *
 * Never sent: names of servers, people or players, domains, IP addresses, content lists, or
 * anything typed into the panel.
 */

/** Raised when a field is added, removed or changes meaning. */
export const TELEMETRY_SCHEMA = 1

/** Distinct errors a panel sends a day. Repeats of one already sent don't count. */
export const TELEMETRY_ERRORS_PER_DAY = 20

/** A random id per panel, made when a switch is first turned on. Linked to nothing else. */
export const TelemetryId = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, 'not a telemetry id')

/** Which build line a panel is on, from its version. */
export const TelemetryChannel = z.enum(['stable', 'nightly', 'pr', 'dev'])
export type TelemetryChannel = z.infer<typeof TelemetryChannel>

/**
 * Features a panel can say it uses, yes or no. Only names in this list are sent, so a new one
 * means a change here.
 */
export const TELEMETRY_FEATURES = [
  'backups.scheduled',
  'backups.offsite',
  'backups.encrypted',
  'modpack',
  'probe',
  'public-page',
  'stats',
  'map',
  'hostnames',
  'router',
  'discord.app',
  'discord.chat',
  'notifications',
  'schedules',
  'api-keys',
  'people',
  'branding',
  'connect',
  'experiments',
] as const
export const TelemetryFeature = z.enum(TELEMETRY_FEATURES)
export type TelemetryFeature = z.infer<typeof TelemetryFeature>

/** A version-like word: digits, letters, dots and dashes, never free text. */
const Word = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[A-Za-z0-9._+-]*$/, 'not a plain word')

const Count = z.number().int().min(0).max(1_000_000)

/** One server, without its name, address or content. */
export const TelemetryServer = z
  .object({
    /** The loader: vanilla, fabric, quilt, neoforge, paper or purpur. */
    type: Word(32),
    minecraft: Word(32),
    /** The loader's own version; null for vanilla, or when it follows the newest. */
    loader: Word(64).nullable(),
    java: z.number().int().min(8).max(99),
  })
  .strict()
export type TelemetryServer = z.infer<typeof TelemetryServer>

/** The daily summary, and one after an update. */
export const TelemetryUsage = z
  .object({
    schema: z.literal(TELEMETRY_SCHEMA),
    kind: z.literal('usage'),
    id: TelemetryId,
    /** `update` when it's the first send since the panel moved to another version. */
    reason: z.enum(['daily', 'update']),
    version: Word(64),
    channel: TelemetryChannel,
    /** The system helper's version; null when it couldn't be reached. */
    agent: Word(64).nullable(),
    /** The OS's own short name and version, like "debian 13". */
    os: z
      .string()
      .max(64)
      .regex(/^[a-z0-9._ -]*$/, 'not an OS name'),
    arch: Word(16),
    cores: z.number().int().min(1).max(4096),
    /** Memory, to the nearest GB. */
    memoryGb: z.number().int().min(0).max(65_536),
    servers: z.array(TelemetryServer).max(200),
    features: z.array(TelemetryFeature).max(TELEMETRY_FEATURES.length),
    /** Crashes in the last day, across every server. */
    crashes: Count,
    /** Jobs that failed in the last day. */
    failedJobs: Count,
  })
  .strict()
export type TelemetryUsage = z.infer<typeof TelemetryUsage>

/** One scrubbed error, with how often it happened since it was last sent. */
export const TelemetryError = z
  .object({
    source: z.enum(['panel', 'agent']),
    /** The error's class or the agent's error code, like TypeError or internal. */
    type: Word(100),
    message: z.string().min(1).max(1000),
    /** Scrubbed, with paths cut to the part inside Flytower. Empty for agent errors. */
    stack: z.string().max(4000),
    /** The API route it happened on, without its query; empty if none. */
    route: z.string().max(200),
    version: Word(64),
    count: z.number().int().min(1).max(1_000_000),
  })
  .strict()
export type TelemetryError = z.infer<typeof TelemetryError>

export const TelemetryErrors = z
  .object({
    schema: z.literal(TELEMETRY_SCHEMA),
    kind: z.literal('errors'),
    id: TelemetryId,
    errors: z.array(TelemetryError).min(1).max(TELEMETRY_ERRORS_PER_DAY),
  })
  .strict()
export type TelemetryErrors = z.infer<typeof TelemetryErrors>

/** What a panel sends to `POST /v1/telemetry`. */
export const TelemetryReport = z.discriminatedUnion('kind', [TelemetryUsage, TelemetryErrors])
export type TelemetryReport = z.infer<typeof TelemetryReport>

/** What a panel sends to `POST /v1/telemetry/delete`: deletes the error reports under the id. */
export const TelemetryDelete = z.object({ id: TelemetryId }).strict()
export type TelemetryDelete = z.infer<typeof TelemetryDelete>

/** The channel a version belongs to: `2026.12.3` is stable, `2026.12.3-nightly.20261222.1` nightly. */
export function telemetryChannel(version: string): TelemetryChannel {
  if (/-pr\.\d+\.\d+$/.test(version)) return 'pr'
  if (/-nightly\.\d{8}\.\d+$/.test(version)) return 'nightly'
  if (/^\d+\.\d+\.\d+$/.test(version)) return 'stable'
  return 'dev'
}

/**
 * The words that say which error this is, whoever sent it: digits, hex and quoted values in
 * the message are blanked, so "port 25566 in use" and "port 25567 in use" are one error.
 */
export function errorSignature(e: Pick<TelemetryError, 'source' | 'type' | 'message' | 'stack'>) {
  const message = e.message
    .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, '""')
    .replace(/\b0x[0-9a-f]+\b|\b[0-9a-f]{8,}\b/gi, '#')
    .replace(/\d+/g, '#')
    .slice(0, 300)
  const frame =
    e.stack
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.startsWith('at ')) ?? ''
  return [e.source, e.type, message, frame.replace(/:\d+(:\d+)?\)?$/, '')].join('\n')
}
