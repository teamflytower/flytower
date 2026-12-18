/**
 * Kinds of off-site storage a backup can be copied to. Today every target is S3-compatible
 * (Backblaze B2, Cloudflare R2, Wasabi, AWS, MinIO), so there is one kind, `s3`. Another kind
 * registers here with its own way of opening a store, and the off-site service uses it
 * through the same ObjectStore interface.
 */
import { Registry } from '../registry'
import { s3Store, type ObjectStore, type TargetInput } from './offsite'

/** A target's connection details, without its name or key prefix. */
export type StoreConfig = Omit<TargetInput, 'name' | 'prefix'>

export interface BackupTargetKind {
  readonly id: string
  /** Opens a store for one target, given its decrypted details. */
  open(config: StoreConfig): ObjectStore
}

export const s3Target: BackupTargetKind = { id: 's3', open: s3Store }

export const backupTargetKinds = new Registry<BackupTargetKind>('kind of backup target')
backupTargetKinds.register(s3Target)

/** The kind every saved target uses until targets record their own. */
export const DEFAULT_TARGET_KIND = 's3'

/** Opens a store for a target through its kind. */
export function openStore(config: StoreConfig, kind = DEFAULT_TARGET_KIND): ObjectStore {
  return backupTargetKinds.get(kind).open(config)
}
