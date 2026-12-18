/**
 * The tag each migration is recorded under in `__flytower_migrations`.
 *
 * Drizzle Kit 0.x named migrations `0000_init.sql` and so on, and installs recorded those
 * names. Drizzle v1 keeps each migration in a folder named from its timestamp
 * (`20261109123736_init/migration.sql`). The folders converted from 0.x keep their old tag, so
 * an existing install sees them as already applied and never runs them twice. Folders made
 * after the upgrade are recorded under the folder name.
 */
export const LAST_LEGACY_FOLDER = '20261218171429_backup_target_kind'

/** `folders` is every migration folder, sorted; returns the tag for the one at `index`. */
export function migrationTag(folders: readonly string[], index: number): string {
  const folder = folders[index]!
  if (folder > LAST_LEGACY_FOLDER) return folder
  return `${String(index).padStart(4, '0')}_${folder.slice(folder.indexOf('_') + 1)}`
}
