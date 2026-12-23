/** Panel-wide settings, stored as JSON in the settings table. Each key has a type and a default. */
import { eq } from 'drizzle-orm'
import { schema, type DbOrTx } from './db'
import type { DiskReport } from '../shared/disk'
import type { BrandingSettings, ImageType } from '../shared/branding'
import type { DiscordApp } from './discord/service'
import type { DiscordRoleMapping } from '../shared/discord'
import type { RouterSettings } from './routing/table'
import type { StoredBackupKey } from './backups/encryption'
import type { PendingSwitches } from './java-switch'
import type { StoredConnect } from './connect/service'
import type { TelemetrySend, TelemetrySettings } from './telemetry/service'

export interface Settings {
  /**
   * The update channel chosen before 2026.12.1, when there were Beta (and, from 1.2 to 1.4,
   * Native) channels. No longer read: every release is stable now.
   */
  'update.channel': 'stable' | 'beta' | 'native'
  /**
   * Experiments: whether System, Updates offers pull request builds and the Nightly channel.
   * Off until someone with a recent passkey check turns it on.
   */
  experiments: { enabled: boolean }
  /** The last disk use measurement, so the System page has figures straight after a restart. */
  'disk.usage': DiskReport
  /** The install's own name, colour and font. Missing fields mean Flytower's own. */
  branding: Partial<BrandingSettings>
  /** Cleaned uploads, base64, with a hash for cache busting. */
  'branding.logo': StoredImage
  'branding.favicon': StoredImage
  /** The connected Discord app, with its bot token sealed. */
  'discord.app': DiscordApp
  /** Discord roles whose members get Flytower roles in slash commands. */
  'discord.roles': DiscordRoleMapping[]
  /** Chat from Discord into the game: whether the panel keeps a Gateway connection open. */
  'discord.chat': { enabled: boolean }
  /** One address for every server: the hostname router's switch, port and messages (#76). */
  router: RouterSettings
  /** The key pair that encrypts off-site copies (#279), its private half sealed. */
  'backups.key': StoredBackupKey
  /** Servers that switch to a newer Java at their next start (#99). */
  'java.pending': PendingSwitches
  /**
   * A random id sent with reports to Flytower (#410), so its rate limits count per install.
   * Made the first time a report is sent; linked to nothing else.
   */
  'feedback.installId': string
  /**
   * Whether the panel offers sending reports to Flytower and GitHub (#411). Off leaves only
   * Tell an admin. Unset means on.
   */
  'feedback.offered': boolean
  /** The link to Flytower Connect, with the box's private key and recovery code sealed. */
  'connect.box': StoredConnect
  /** Opt-in telemetry's switches, id and daily counts (#412). Unset means off. */
  telemetry: Partial<TelemetrySettings>
  /** The last 10 telemetry sends, exactly as they went, newest first. */
  'telemetry.log': TelemetrySend[]
  /** Starters saved from servers or uploaded, as YAML, newest last. */
  'starters.saved': SavedStarterRow[]
}

export interface SavedStarterRow {
  id: string
  yaml: string
  savedAt: string
}

export interface StoredImage {
  type: ImageType
  data: string
  hash: string
}

export function getSetting<K extends keyof Settings>(db: DbOrTx, key: K): Settings[K] | undefined {
  const row = db.select().from(schema.settings).where(eq(schema.settings.key, key)).get()
  return row?.value as Settings[K] | undefined
}

export function setSetting<K extends keyof Settings>(db: DbOrTx, key: K, value: Settings[K]) {
  db.insert(schema.settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value, updatedAt: new Date() } })
    .run()
}

export function deleteSetting(db: DbOrTx, key: keyof Settings) {
  db.delete(schema.settings).where(eq(schema.settings.key, key)).run()
}
