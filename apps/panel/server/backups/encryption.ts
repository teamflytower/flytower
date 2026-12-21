/**
 * Encryption for off-site copies (#279). Copies are standard age files (age-encryption.org/v1)
 * to one post-quantum hybrid recipient (ML-KEM-768 + X25519, `age1pq1…`), so anything that
 * leaves the machine can be opened by `age -d` (1.3 or later) with the recovery kit and nothing
 * else. One key pair per panel: the public key encrypts uploads, the private key is sealed in
 * the settings table and only used to restore a copy on this machine.
 */
import { Decrypter, Encrypter, generateHybridIdentity, identityToRecipient } from 'age-encryption'
import { schema, type DbOrTx } from '../db'
import { getSetting, setSetting } from '../settings'

/** What's stored under the `backups.key` setting. */
export interface StoredBackupKey {
  /** The `age1pq1…` recipient. Not secret. */
  publicKey: string
  /** The `AGE-SECRET-KEY-PQ-1…` identity, sealed like target secrets. */
  secretSealed: string
  createdAt: string
  /** When the recovery kit was last downloaded; null until it has been. */
  kitAt: string | null
  /** True when the key came from an imported recovery kit rather than being made here. */
  imported?: boolean
}

/** The key as the browser sees it: never the secret. */
export interface BackupKeyState {
  publicKey: string
  createdAt: string
  kitAt: string | null
  imported: boolean
}

export class KeyError extends Error {}

const SECRET_RE = /AGE-SECRET-KEY-PQ-1[0-9A-Z]+/

/** Encrypts a stream to a recipient. The result can report the exact ciphertext size. */
export async function encryptStream(input: ReadableStream<Uint8Array>, recipient: string) {
  const e = new Encrypter()
  e.addRecipient(recipient)
  return e.encrypt(input)
}

/** The exact size of a `plainBytes` copy once encrypted to `recipient`. */
export async function cipherSize(plainBytes: number, recipient: string): Promise<number> {
  const sizer = await encryptStream(new Blob([]).stream(), recipient)
  await sizer.cancel().catch(() => {})
  return sizer.size(plainBytes)
}

/**
 * The plain size of a copy encrypted to `recipient`, from its encrypted size, or null if no plain
 * size gives exactly that (the copy was made with another key, or isn't an age file).
 */
export async function plainSize(cipherSize: number, recipient: string): Promise<number | null> {
  const sizer = await encryptStream(new Blob([]).stream(), recipient)
  await sizer.cancel().catch(() => {})
  let lo = 0
  let hi = cipherSize
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2)
    const size = sizer.size(mid)
    if (size === cipherSize) return mid
    if (size < cipherSize) lo = mid + 1
    else hi = mid - 1
  }
  return null
}

/**
 * Passes a stream through, letting the rest of the panel run between chunks. A long copy is
 * read, encrypted or decrypted in one chain of promises, which otherwise never hands the event
 * loop back: the panel stopped answering for the whole of a large upload.
 */
export function breathing(input: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  return input.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      async transform(chunk, controller) {
        controller.enqueue(chunk)
        await new Promise<void>((resolve) => setImmediate(resolve))
      },
    }),
  )
}

/** Decrypts a stream with an identity. Tampered or truncated input errors while reading. */
export async function decryptStream(input: ReadableStream<Uint8Array>, identity: string) {
  const d = new Decrypter()
  d.addIdentity(identity)
  return d.decrypt(input)
}

export interface KeyDeps {
  db: DbOrTx
  seal: (plain: string) => Promise<string>
  unseal: (sealed: string) => Promise<string>
  now?: () => Date
}

/** The panel's one backup key pair. */
export class BackupKeys {
  private now: () => Date

  constructor(private deps: KeyDeps) {
    this.now = deps.now ?? (() => new Date())
  }

  private stored() {
    return getSetting(this.deps.db, 'backups.key')
  }

  state(): BackupKeyState | null {
    const k = this.stored()
    if (!k) return null
    return {
      publicKey: k.publicKey,
      createdAt: k.createdAt,
      kitAt: k.kitAt,
      imported: !!k.imported,
    }
  }

  /** The recipient for uploads, making the key pair the first time. `made` says if it was new. */
  async ensure(): Promise<{ publicKey: string; made: boolean }> {
    const k = this.stored()
    if (k) return { publicKey: k.publicKey, made: false }
    const secret = await generateHybridIdentity()
    const publicKey = await identityToRecipient(secret)
    const stored = this.storeOnce({
      publicKey,
      secretSealed: await this.deps.seal(secret),
      createdAt: this.now().toISOString(),
      kitAt: null,
    })
    // Another call may have made one while this one awaited: the first key stays.
    return { publicKey: stored.publicKey, made: stored.publicKey === publicKey }
  }

  /**
   * Writes the key only if there is none, then returns whatever is stored. The key must never
   * change once made, since copies may already be encrypted to it.
   */
  private storeOnce(value: StoredBackupKey): StoredBackupKey {
    this.deps.db
      .insert(schema.settings)
      .values({ key: 'backups.key', value })
      .onConflictDoNothing()
      .run()
    return this.stored()!
  }

  /** The recipient, or null if no key has been made yet. */
  recipient(): string | null {
    return this.stored()?.publicKey ?? null
  }

  /** The private key, for restoring. Null when this panel has no key. */
  async identity(): Promise<string | null> {
    const k = this.stored()
    return k ? this.deps.unseal(k.secretSealed) : null
  }

  /** The recovery kit's text, and a note that it was downloaded. */
  async kit(panelName: string, connectRecoveryCode?: string | null): Promise<string> {
    const k = this.stored()
    if (!k)
      throw new KeyError(
        'There is no backup key yet. Switch encryption on for a storage target first.',
      )
    const secret = await this.deps.unseal(k.secretSealed)
    const at = this.now()
    setSetting(this.deps.db, 'backups.key', { ...k, kitAt: at.toISOString() })
    return recoveryKit({
      panelName,
      publicKey: k.publicKey,
      secret,
      createdAt: k.createdAt,
      at,
      connectRecoveryCode,
    })
  }

  /**
   * Takes the key from a recovery kit, for a rebuilt machine that needs to read old copies.
   * Refused once a key exists, so a key is never swapped from under copies made with it.
   */
  async import(text: string): Promise<BackupKeyState> {
    if (this.stored()) {
      throw new KeyError(
        'This panel already has a backup key. Copies made with it would become unreadable, so it is never replaced.',
      )
    }
    const secret = parseKit(text)
    let publicKey: string
    try {
      publicKey = await identityToRecipient(secret)
    } catch {
      throw new KeyError(
        "That key isn't valid. Paste the whole recovery kit, or the line starting AGE-SECRET-KEY-PQ-1.",
      )
    }
    const at = this.now().toISOString()
    const stored = this.storeOnce({
      publicKey,
      secretSealed: await this.deps.seal(secret),
      createdAt: at,
      // They already hold the kit they pasted.
      kitAt: at,
      imported: true,
    })
    if (stored.publicKey !== publicKey) {
      throw new KeyError(
        'This panel already has a backup key. Copies made with it would become unreadable, so it is never replaced.',
      )
    }
    return this.state()!
  }
}

/** Finds the private key in a recovery kit (or a bare key). */
export function parseKit(text: string): string {
  const m = text.match(SECRET_RE)
  if (!m) {
    throw new KeyError(
      "That doesn't contain a backup key. Paste the whole recovery kit, or the line starting AGE-SECRET-KEY-PQ-1.",
    )
  }
  return m[0]
}

/**
 * The recovery kit: a plain text file that is also a valid age identity file (age ignores
 * lines starting with #), so `age -d -i kit.txt` works on it directly.
 */
export function recoveryKit(o: {
  panelName: string
  publicKey: string
  secret: string
  createdAt: string
  at: Date
  /** Brings a rebuilt panel back to Flytower Connect as the same box, with its copies. */
  connectRecoveryCode?: string | null
}): string {
  const lines = [
    `# Flytower backup recovery kit`,
    `#`,
    `# Panel: ${o.panelName}`,
    `# Key made: ${o.createdAt}`,
    `# Kit downloaded: ${o.at.toISOString()}`,
    `#`,
    `# This file holds the private key that opens this panel's encrypted off-site backups.`,
    `# Keep it somewhere safe that is NOT this machine: a password manager, or a printout in`,
    `# a drawer. Anyone with this file and access to your storage can open your backups.`,
    `# Without it, losing this machine means losing every encrypted copy: nobody, including`,
    `# Flytower's developers, can recover them.`,
    `#`,
    `# To restore on a rebuilt panel: System > Storage > Use a recovery kit, and paste this`,
    `# file before switching encryption on. Then add your storage again and press Find copies.`,
    `#`,
    `# To open a copy by hand, with age 1.3 or later (https://age-encryption.org):`,
    `#`,
    `#   age -d -i flytower-recovery-kit.txt -o backup.tar.zst backup.tar.zst.age`,
    `#`,
    ...(o.connectRecoveryCode
      ? [
          `# Flytower Connect recovery code: ${o.connectRecoveryCode}`,
          `# On a rebuilt panel, link to Connect and enter this code when you approve, so the`,
          `# panel comes back as the same box with its copies. Then use Find copies.`,
          `#`,
        ]
      : []),
    `# The key is post-quantum (ML-KEM-768 + X25519). Public key, for reference:`,
    `# ${o.publicKey}`,
    `#`,
    o.secret,
    '',
  ]
  return lines.join('\n')
}
