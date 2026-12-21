/**
 * Off-site copies of backups, on S3-compatible storage (Backblaze B2, Cloudflare R2,
 * Wasabi, AWS, MinIO). Uploads happen in the background after a backup and retry on
 * failure; deleting a backup deletes its copy; a backup whose local file is gone can still
 * be restored from its copy.
 */
import { stat } from 'node:fs/promises'
import { and, eq, inArray, isNull, lt } from 'drizzle-orm'
import { schema, type Db } from '../db'
import type { Notifier } from '../notify/types'
import { openStream, sealStream } from './crypto-thread'
import { breathing, cipherSize, decryptStream, plainSize, type BackupKeys } from './encryption'

export type Target = typeof schema.backupTargets.$inferSelect
type Backup = typeof schema.backups.$inferSelect

/** What Flytower needs from a bucket. */
export interface ObjectStore {
  /** Stores an object. `size` is its exact length, for stores that must know it up front. */
  put(key: string, body: ReadableStream<Uint8Array>, size?: number): Promise<void>
  /** The object's bytes. */
  get(key: string): Promise<ReadableStream<Uint8Array>>
  delete(key: string): Promise<void>
  /** The object's size, or null if there is none. */
  size(key: string): Promise<number | null>
  /** Every object under `prefix` (or the store's own folder), if the store can list. */
  list?(prefix?: string): Promise<{ key: string; size: number }[]>
}

/** The kind of target that is Flytower Connect: always encrypted, set up by linking. */
export const CONNECT_KIND = 'connect'

export interface TargetInput {
  name: string
  endpoint: string
  region: string
  bucket: string
  prefix: string
  accessKeyId: string
  secretAccessKey: string
  /** Encrypt copies before they leave the machine (#279). */
  encrypt?: boolean
}

export interface OffsiteDeps {
  db: Db
  /** Builds a store for a target of the given kind (`s3` if left out), given its decrypted secret. */
  store: (target: Omit<TargetInput, 'name' | 'prefix'>, kind?: string) => ObjectStore
  /** Encrypts and decrypts target secrets. */
  seal: (plain: string) => Promise<string>
  unseal: (sealed: string) => Promise<string>
  /** The local path of a backup's archive. */
  localPath: (row: Backup) => string
  now?: () => Date
  /** Delays between retries; tests shorten them. */
  backoffMs?: number[]
  /** Tells people when copies keep failing, and when they work again. */
  notifier?: Notifier
  /** The panel's backup key pair; needed for encrypted targets. */
  keys?: BackupKeys
}

export class OffsiteError extends Error {}

const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000]

/** Whether this panel's key opens a copy: reads only as far as the first chunk. */
async function opens(store: ObjectStore, key: string, identity: string): Promise<boolean> {
  try {
    const reader = (await decryptStream(await store.get(key), identity)).getReader()
    try {
      await reader.read()
      return true
    } finally {
      await reader.cancel().catch(() => {})
    }
  } catch {
    return false
  }
}

/** A copy's key below the target's folder: `<server>/<server>-<stamp>[-<kind>].tar.zst[.age]`. */
const COPY =
  /^([a-z][a-z0-9-]{1,30})\/(\1-(\d{8}T\d{6}Z)(?:-(manual|scheduled|safety))?\.tar\.zst)(\.age)?$/

function stampDate(stamp: string): Date {
  const [, y, mo, d, h, mi, s] = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(stamp)!
  return new Date(Date.UTC(+y!, +mo! - 1, +d!, +h!, +mi!, +s!))
}
const MAX_ATTEMPTS = 6

/** Turns an S3 or network error into something a person can act on. */
export function explain(err: unknown): string {
  const e = err as { code?: string; message?: string; name?: string }
  const code = e.code ?? e.name ?? ''
  const msg = e.message ?? String(err)
  if (/AccessDenied|InvalidAccessKeyId|SignatureDoesNotMatch|Forbidden|403/i.test(code + msg))
    return 'The storage refused the key. Check the access key, secret and their permissions.'
  if (/NoSuchBucket/i.test(code + msg)) return "That bucket doesn't exist."
  if (/ECONNREFUSED|ENOTFOUND|ConnectionRefused|Unable to connect|fetch failed/i.test(code + msg))
    return "Couldn't reach the storage endpoint. Check the address."
  return msg.slice(0, 300)
}

export class OffsiteService {
  private now: () => Date
  private backoff: number[]
  private current: Promise<void> | null = null
  private again = false
  private timers = new Set<ReturnType<typeof setTimeout>>()

  constructor(private deps: OffsiteDeps) {
    this.now = deps.now ?? (() => new Date())
    this.backoff = deps.backoffMs ?? BACKOFF_MS
  }

  // ----------------------------------------------------------------- targets

  /** Targets as the browser sees them: never the secret. */
  targets() {
    return this.deps.db
      .select({
        id: schema.backupTargets.id,
        name: schema.backupTargets.name,
        kind: schema.backupTargets.kind,
        endpoint: schema.backupTargets.endpoint,
        region: schema.backupTargets.region,
        bucket: schema.backupTargets.bucket,
        prefix: schema.backupTargets.prefix,
        accessKeyId: schema.backupTargets.accessKeyId,
        encrypt: schema.backupTargets.encrypt,
        createdAt: schema.backupTargets.createdAt,
      })
      .from(schema.backupTargets)
      .all()
  }

  target(id: number): Target {
    const t = this.deps.db
      .select()
      .from(schema.backupTargets)
      .where(eq(schema.backupTargets.id, id))
      .get()
    if (!t) throw new OffsiteError('No such backup target.')
    return t
  }

  targetByName(name: string): Target | undefined {
    return this.deps.db
      .select()
      .from(schema.backupTargets)
      .where(eq(schema.backupTargets.name, name))
      .get()
  }

  private async storeFor(t: Target): Promise<ObjectStore> {
    return this.deps.store(
      {
        endpoint: t.endpoint,
        region: t.region,
        bucket: t.bucket,
        accessKeyId: t.accessKeyId,
        secretAccessKey: await this.deps.unseal(t.secretSealed),
      },
      t.kind,
    )
  }

  /** Writes, reads back and deletes a small object; throws naming the step that failed. */
  async test(input: TargetInput): Promise<void> {
    const store = this.deps.store(input)
    const key = `${input.prefix ? `${input.prefix}/` : ''}.flytower-test-${Date.now()}`
    const step = async (what: string, fn: () => Promise<unknown>) => {
      try {
        await fn()
      } catch (err) {
        throw new OffsiteError(`${what} failed: ${explain(err)}`)
      }
    }
    await step('Writing a test file', () => store.put(key, new Blob(['flytower']).stream()))
    await step('Reading it back', async () => {
      if ((await store.size(key)) !== 8) throw new Error('the test file came back wrong')
    })
    await step('Deleting it', () => store.delete(key))
  }

  private keys(): BackupKeys {
    if (!this.deps.keys) throw new OffsiteError('Encryption is not available here.')
    return this.deps.keys
  }

  /** Makes the backup key if there isn't one yet; says whether it was made. */
  private async ensureKey(): Promise<boolean> {
    return (await this.keys().ensure()).made
  }

  async addTarget(input: TargetInput) {
    if (this.targetByName(input.name)) {
      throw new OffsiteError(`There's already a target called ${input.name}.`)
    }
    await this.test(input)
    const { secretAccessKey, encrypt = false, ...rest } = input
    const keyMade = encrypt ? await this.ensureKey() : false
    const added = this.deps.db
      .insert(schema.backupTargets)
      .values({ ...rest, encrypt, secretSealed: await this.deps.seal(secretAccessKey) })
      .returning({ id: schema.backupTargets.id, name: schema.backupTargets.name })
      .get()
    return { ...added, keyMade }
  }

  /** Adds Flytower Connect as a target. Its copies are always encrypted. */
  async addConnectTarget(name = 'Flytower Connect') {
    const existing = this.deps.db
      .select({ id: schema.backupTargets.id })
      .from(schema.backupTargets)
      .where(eq(schema.backupTargets.kind, CONNECT_KIND))
      .get()
    if (existing) throw new OffsiteError('Flytower Connect is already a target.')
    if (this.targetByName(name)) throw new OffsiteError(`There's already a target called ${name}.`)
    const keyMade = await this.ensureKey()
    const added = this.deps.db
      .insert(schema.backupTargets)
      .values({
        name,
        kind: CONNECT_KIND,
        endpoint: '',
        bucket: '',
        prefix: '',
        accessKeyId: '',
        secretSealed: await this.deps.seal(''),
        encrypt: true,
      })
      .returning({ id: schema.backupTargets.id, name: schema.backupTargets.name })
      .get()
    return { ...added, keyMade }
  }

  /**
   * Switches encryption on or off for a target. Only new copies change: copies already made
   * stay as they are, and both kinds restore.
   */
  async setEncrypt(id: number, encrypt: boolean) {
    const t = this.target(id)
    if (!encrypt && t.kind === CONNECT_KIND) {
      throw new OffsiteError('Copies to Flytower Connect are always encrypted.')
    }
    const keyMade = encrypt ? await this.ensureKey() : false
    this.deps.db
      .update(schema.backupTargets)
      .set({ encrypt })
      .where(eq(schema.backupTargets.id, id))
      .run()
    return { name: t.name, keyMade }
  }

  /**
   * Removes a target. Servers using it stop copying; copies already made stay in the bucket,
   * but Flytower forgets them, since it can no longer reach them. A backup that only had its
   * off-site copy left is dropped from the list the next time it's read.
   */
  removeTarget(id: number) {
    const t = this.target(id)
    const { db } = this.deps
    db.update(schema.servers)
      .set({ offsiteTarget: null })
      .where(eq(schema.servers.offsiteTarget, id))
      .run()
    db.update(schema.backups)
      .set({ offsiteState: null, offsiteTarget: null, offsiteKey: null, offsiteError: null })
      .where(eq(schema.backups.offsiteTarget, id))
      .run()
    db.delete(schema.backupTargets).where(eq(schema.backupTargets.id, id)).run()
    return t
  }

  // ----------------------------------------------------------------- uploads

  /** Marks a new backup for upload if its server has a target, and starts uploading. */
  queue(row: Backup) {
    const server = this.deps.db
      .select({ target: schema.servers.offsiteTarget })
      .from(schema.servers)
      .where(eq(schema.servers.name, row.server))
      .get()
    if (!server?.target) return
    const t = this.deps.db
      .select({ prefix: schema.backupTargets.prefix, encrypt: schema.backupTargets.encrypt })
      .from(schema.backupTargets)
      .where(eq(schema.backupTargets.id, server.target))
      .get()
    if (!t) return
    const key =
      [t.prefix, row.server, row.file].filter(Boolean).join('/') + (t.encrypt ? '.age' : '')
    this.deps.db
      .update(schema.backups)
      .set({
        offsiteState: 'pending',
        offsiteTarget: server.target,
        offsiteKey: key,
        offsiteEncrypted: t.encrypt,
        offsiteError: null,
        offsiteAttempts: 0,
      })
      .where(eq(schema.backups.id, row.id))
      .run()
    void this.kick()
  }

  /** Queues a server's backups that have never been copied (after it gains a target). */
  queueServer(server: string) {
    const waiting = this.deps.db
      .select()
      .from(schema.backups)
      .where(and(eq(schema.backups.server, server), isNull(schema.backups.offsiteState)))
      .all()
    for (const row of waiting) this.queue(row)
  }

  /** Tries a failed upload again now. */
  retry(id: number) {
    this.deps.db
      .update(schema.backups)
      .set({ offsiteState: 'pending', offsiteError: null, offsiteAttempts: 0 })
      .where(and(eq(schema.backups.id, id), eq(schema.backups.offsiteState, 'failed')))
      .run()
    void this.kick()
  }

  /** Uploads everything pending, one at a time. Resolves when the queue is empty. */
  kick(): Promise<void> {
    if (this.current) {
      this.again = true
      return this.current
    }
    this.current = (async () => {
      // Without this the body can finish (and clear `current`) before `current` is set.
      await Promise.resolve()
      try {
        do {
          this.again = false
          const pending = this.deps.db
            .select()
            .from(schema.backups)
            .where(eq(schema.backups.offsiteState, 'pending'))
            .all()
          for (const row of pending) await this.upload(row)
        } while (this.again)
      } finally {
        this.current = null
      }
    })()
    return this.current
  }

  private async upload(row: Backup) {
    const { db } = this.deps
    const set = (v: Partial<Backup>) =>
      db.update(schema.backups).set(v).where(eq(schema.backups.id, row.id)).run()
    if (!row.offsiteTarget || !row.offsiteKey) return
    set({ offsiteState: 'uploading' })
    try {
      const t = this.target(row.offsiteTarget)
      const path = this.deps.localPath(row)
      await stat(path)
      const store = await this.storeFor(t)
      let body: ReadableStream<Uint8Array> = Bun.file(path).stream()
      let expected = row.bytes
      if (row.offsiteEncrypted) {
        // Streamed straight through: the plain archive is never written anywhere else.
        const { publicKey } = await this.keys().ensure()
        expected = await cipherSize(row.bytes, publicKey)
        body = await sealStream(body, publicKey)
      }
      body = breathing(body)
      try {
        await store.put(row.offsiteKey, body, expected)
      } catch (err) {
        // Close the archive (and the encryptor) rather than leave them half read.
        await body.cancel().catch(() => {})
        throw err
      }
      const size = await store.size(row.offsiteKey)
      if (size !== expected) {
        throw new Error(`the copy is ${size ?? 'missing'} bytes, not ${expected}`)
      }
      // Deleted or pruned while it was uploading: that delete saw no copy to remove, so the
      // copy just made would be left in the bucket with nothing pointing at it.
      if (
        !db
          .select({ id: schema.backups.id })
          .from(schema.backups)
          .where(eq(schema.backups.id, row.id))
          .get()
      ) {
        await store
          .delete(row.offsiteKey)
          .catch((err) =>
            console.error(`[flytower] couldn't delete the off-site copy of ${row.file}`, err),
          )
        return
      }
      set({ offsiteState: 'done', offsiteError: null, offsiteAt: this.now() })
      this.deps.notifier?.resolve({
        kind: 'offsite.failed',
        server: row.server,
        title: 'Off-site copies are working again',
        detail: `${row.file} was copied to off-site storage.`,
        severity: 'ok',
        link: `/servers/${row.server}/world#backups`,
      })
    } catch (err) {
      console.error(`[flytower] off-site copy of ${row.server}/${row.file} failed`, err)
      const attempts = row.offsiteAttempts + 1
      // A deleted backup or target has nothing left to retry.
      const gone = !db.select().from(schema.backups).where(eq(schema.backups.id, row.id)).get()
      if (gone) return
      set({ offsiteState: 'failed', offsiteError: explain(err), offsiteAttempts: attempts })
      const wait = this.backoff[attempts - 1]
      const retrying = wait !== undefined && attempts < MAX_ATTEMPTS
      // One blip that the next try fixes isn't worth a message.
      if (attempts >= 2 || !retrying) {
        this.deps.notifier?.notify({
          kind: 'offsite.failed',
          server: row.server,
          title: 'Copying a backup off-site failed',
          detail: `${explain(err)} Flytower keeps retrying for a while, and you can retry it from the Backups tab.`,
          severity: 'warning',
          link: `/servers/${row.server}/world#backups`,
        })
      }
      if (retrying) {
        const timer = setTimeout(() => {
          this.timers.delete(timer)
          set({ offsiteState: 'pending' })
          void this.kick()
        }, wait)
        this.timers.add(timer)
      }
    }
  }

  /** Picks up uploads left pending or cut off by a restart, and failures still retrying. */
  sweep() {
    this.deps.db
      .update(schema.backups)
      .set({ offsiteState: 'pending' })
      .where(
        and(
          inArray(schema.backups.offsiteState, ['uploading', 'failed']),
          lt(schema.backups.offsiteAttempts, MAX_ATTEMPTS),
        ),
      )
      .run()
    return this.kick()
  }

  stop() {
    for (const t of this.timers) clearTimeout(t)
    this.timers.clear()
  }

  // ----------------------------------------------------------------- copies

  /**
   * Finds copies in a target that this panel doesn't know about, such as those a previous
   * install made before the machine was rebuilt, and lists them as off-site only backups so they
   * can be restored. Encrypted copies need the backup key (from the recovery kit) to be sized.
   */
  async discover(id: number): Promise<{ found: number; added: number; skipped: number }> {
    const t = this.target(id)
    const store = await this.storeFor(t)
    if (!store.list) throw new OffsiteError("This storage can't list its copies.")
    const prefix = t.prefix ? `${t.prefix}/` : ''
    let objects: { key: string; size: number }[]
    try {
      objects = await store.list(prefix)
    } catch (err) {
      throw new OffsiteError(`Listing the copies failed: ${explain(err)}`)
    }
    const publicKey = this.deps.keys?.state()?.publicKey ?? null
    const identity = publicKey ? await this.deps.keys!.identity() : null
    let found = 0
    let added = 0
    let skipped = 0
    for (const o of objects) {
      const m = COPY.exec(o.key.slice(prefix.length))
      if (!m || !o.key.startsWith(prefix)) continue
      found++
      const [, server, file, stamp, kind, age] = m
      const known = this.deps.db
        .select({ id: schema.backups.id })
        .from(schema.backups)
        .where(and(eq(schema.backups.server, server!), eq(schema.backups.file, file!)))
        .get()
      if (known) continue
      const encrypted = Boolean(age)
      const bytes = !encrypted
        ? o.size
        : publicKey && identity && (await opens(store, o.key, identity))
          ? await plainSize(o.size, publicKey)
          : null
      // Made with another key, or no key here yet: it couldn't be restored anyway.
      if (bytes === null) {
        skipped++
        continue
      }
      const createdAt = stampDate(stamp!)
      // A second search running at once may have added it meanwhile.
      const inserted = this.deps.db
        .insert(schema.backups)
        .values({
          server: server!,
          file: file!,
          bytes,
          kind: (kind as 'manual' | 'scheduled' | 'safety' | undefined) ?? 'manual',
          createdAt,
          offsiteState: 'done',
          offsiteTarget: t.id,
          offsiteKey: o.key,
          offsiteEncrypted: encrypted,
          offsiteAt: createdAt,
        })
        .onConflictDoNothing()
        .run()
      if (inserted.changes) added++
    }
    return { found, added, skipped }
  }

  /** Deletes a backup's off-site copy, if it has one. Errors are logged, not thrown. */
  async removeCopy(row: Backup) {
    if (!row.offsiteTarget || !row.offsiteKey || row.offsiteState !== 'done') return
    try {
      const t = this.target(row.offsiteTarget)
      await (await this.storeFor(t)).delete(row.offsiteKey)
    } catch (err) {
      console.error(`[flytower] couldn't delete the off-site copy of ${row.file}`, err)
    }
  }

  /** Downloads a backup's copy to its local path, decrypting it if needed and checking the size. */
  async fetch(row: Backup): Promise<void> {
    if (row.offsiteState !== 'done' || !row.offsiteTarget || !row.offsiteKey) {
      throw new OffsiteError('This backup has no off-site copy.')
    }
    const store = await this.storeFor(this.target(row.offsiteTarget))
    const path = this.deps.localPath(row)
    const { mkdir, rename } = await import('node:fs/promises')
    const { dirname } = await import('node:path')
    await mkdir(dirname(path), { recursive: true, mode: 0o750 })
    const partial = `${path}.download`
    let identity: string | null = null
    if (row.offsiteEncrypted) {
      identity = (await this.deps.keys?.identity()) ?? null
      if (!identity) {
        throw new OffsiteError(
          "This copy is encrypted and this panel doesn't have its key. Add the key from your recovery kit in System › Storage, then try again.",
        )
      }
    }
    let bytes: number
    try {
      bytes = await download(store, row.offsiteKey, identity, partial)
    } catch (err) {
      await Bun.file(partial)
        .delete()
        .catch(() => {})
      if (err instanceof DecryptError) {
        throw new OffsiteError(
          "The off-site copy couldn't be decrypted. It may have been changed or cut short in storage, or made with a different key.",
        )
      }
      if (err instanceof LocalError) {
        throw new OffsiteError(
          `Saving the downloaded copy on this machine failed: ${explain(err.cause)}`,
        )
      }
      throw new OffsiteError(
        `Downloading the off-site copy failed: ${explain(err instanceof SourceError ? err.cause : err)}`,
      )
    }
    if (bytes !== row.bytes) {
      await Bun.file(partial)
        .delete()
        .catch(() => {})
      throw new OffsiteError(`The off-site copy is ${bytes} bytes, not ${row.bytes}.`)
    }
    await rename(partial, path)
  }
}

/** Errors from the bucket, the decryptor and this machine's disk, told apart by where they came from. */
class SourceError extends Error {
  constructor(cause: unknown) {
    super('reading the copy failed', { cause })
  }
}
class DecryptError extends Error {
  constructor(cause: unknown) {
    super('decryption failed', { cause })
  }
}
class LocalError extends Error {
  constructor(cause: unknown) {
    super('writing the copy failed', { cause })
  }
}

/** The bucket's stream, with any error it raises tagged as the bucket's. */
function tagSource(s: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const reader = s.getReader()
  return new ReadableStream<Uint8Array>({
    async pull(c) {
      try {
        const { done, value } = await reader.read()
        if (done) c.close()
        else c.enqueue(value)
      } catch (err) {
        c.error(new SourceError(err))
      }
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  })
}

/**
 * Streams an object to `path` (through the decryptor when there's an identity) and returns
 * the bytes written. Throws a SourceError, DecryptError or LocalError.
 */
async function download(
  store: ObjectStore,
  key: string,
  identity: string | null,
  path: string,
): Promise<number> {
  let body: ReadableStream<Uint8Array>
  try {
    body = tagSource(await store.get(key))
  } catch (err) {
    throw new SourceError(err)
  }
  // Anything that isn't the bucket's own error, from here on, is the decryptor's.
  const fromStream = (err: unknown) =>
    err instanceof SourceError ? err : identity ? new DecryptError(err) : new SourceError(err)
  if (identity) {
    try {
      body = await openStream(body, identity)
    } catch (err) {
      throw fromStream(err)
    }
  }
  const reader = breathing(body).getReader()
  let sink: Bun.FileSink
  try {
    sink = Bun.file(path).writer()
  } catch (err) {
    await reader.cancel().catch(() => {})
    throw new LocalError(err)
  }
  let bytes = 0
  try {
    for (;;) {
      let chunk: Awaited<ReturnType<typeof reader.read>>
      try {
        chunk = await reader.read()
      } catch (err) {
        throw fromStream(err)
      }
      if (chunk.done) break
      try {
        await sink.write(chunk.value)
      } catch (err) {
        throw new LocalError(err)
      }
      bytes += chunk.value.byteLength
    }
    try {
      await sink.end()
    } catch (err) {
      throw new LocalError(err)
    }
  } catch (err) {
    await reader.cancel().catch(() => {})
    await Promise.resolve(sink.end()).catch(() => {})
    throw err
  }
  return bytes
}

/** A store backed by Bun's S3 client. */
export function s3Store(t: Omit<TargetInput, 'name' | 'prefix'>): ObjectStore {
  const client = new Bun.S3Client({
    endpoint: t.endpoint,
    region: t.region || 'auto',
    bucket: t.bucket,
    accessKeyId: t.accessKeyId,
    secretAccessKey: t.secretAccessKey,
  })
  return {
    async put(key, body) {
      const writer = client.file(key).writer({ partSize: 16 * 1024 * 1024, retry: 3 })
      for await (const chunk of body) {
        await writer.write(chunk)
      }
      await writer.end()
    },
    async get(key) {
      return client.file(key).stream()
    },
    async delete(key) {
      await client.delete(key)
    },
    async size(key) {
      try {
        return (await client.stat(key)).size
      } catch (err) {
        if (/NoSuchKey|NotFound|404/i.test(String((err as Error).message ?? err))) return null
        throw err
      }
    },
    async list(prefix = '') {
      const out: { key: string; size: number }[] = []
      let startAfter: string | undefined
      for (;;) {
        const page = await client.list({ prefix, startAfter, maxKeys: 1000 })
        for (const o of page.contents ?? []) out.push({ key: o.key, size: o.size ?? 0 })
        if (!page.isTruncated || !page.contents?.length) return out
        startAfter = page.contents.at(-1)!.key
      }
    },
  }
}

/** Seals secrets with AES-256-GCM under a key derived from the app secret. */
export function sealer(hexKey: () => Promise<string>) {
  let key: Promise<CryptoKey> | undefined
  const getKey = () =>
    (key ??= hexKey().then((hex) =>
      crypto.subtle.importKey('raw', Buffer.from(hex, 'hex'), 'AES-GCM', false, [
        'encrypt',
        'decrypt',
      ]),
    ))
  return {
    async seal(plain: string) {
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const ct = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv },
        await getKey(),
        new TextEncoder().encode(plain),
      )
      return `v1:${Buffer.concat([iv, new Uint8Array(ct)]).toString('base64')}`
    },
    async unseal(sealed: string) {
      if (!sealed.startsWith('v1:')) throw new OffsiteError('Unreadable stored secret.')
      const raw = Buffer.from(sealed.slice(3), 'base64')
      try {
        const pt = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: raw.subarray(0, 12) },
          await getKey(),
          raw.subarray(12),
        )
        return new TextDecoder().decode(pt)
      } catch {
        throw new OffsiteError(
          "The stored secret can't be read; the app secret may have changed. Remove the target and add it again.",
        )
      }
    },
  }
}
