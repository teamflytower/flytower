/**
 * Flytower Connect as a backup target. Copies go straight from this machine to Connect's
 * bucket, already encrypted, with short-lived keys Connect hands out: one object per upload
 * to write, and this box's own folder to read. Deletes go through Connect.
 */
import type { ObjectStore } from '../backups/offsite'
import type { BucketAccess } from './protocol'
import { ConnectError, type ConnectClient } from './client'

/** The part of Bun's S3 client the store uses; tests swap in a fake. */
export interface Bucket {
  put(key: string, body: ReadableStream<Uint8Array>): Promise<void>
  get(key: string): ReadableStream<Uint8Array>
  size(key: string): Promise<number | null>
  list(prefix: string): Promise<{ key: string; size: number }[]>
}

export function s3Bucket(access: BucketAccess): Bucket {
  const client = new Bun.S3Client({
    endpoint: access.endpoint,
    region: access.region,
    bucket: access.bucket,
    accessKeyId: access.accessKeyId,
    secretAccessKey: access.secretAccessKey,
    sessionToken: access.sessionToken,
  })
  return {
    async put(key, body) {
      const writer = client.file(key).writer({ partSize: 16 * 1024 * 1024, retry: 3 })
      for await (const chunk of body) await writer.write(chunk)
      await writer.end()
    },
    get: (key) => client.file(key).stream(),
    async size(key) {
      try {
        return (await client.stat(key)).size
      } catch (err) {
        if (/NoSuchKey|NotFound|404/i.test(String((err as Error).message ?? err))) return null
        throw err
      }
    },
    async list(prefix) {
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

/** Read keys are reused until this long before they run out. */
const READ_MARGIN_MS = 5 * 60_000

export function connectStore(
  client: () => Promise<ConnectClient | null>,
  bucket: (access: BucketAccess) => Bucket = s3Bucket,
  now: () => number = Date.now,
): ObjectStore {
  type Reader = { boxId: string | null; access: BucketAccess & { prefix: string }; bucket: Bucket }
  let reader: Reader | null = null

  const linked = async () => {
    const c = await client()
    if (!c) throw new ConnectError(0, 'This panel is not linked to Flytower Connect.')
    return c
  }
  // Read keys belong to one box: a relink as another box, or keys Connect ended early, must not
  // keep being used, so they are dropped on a box change and on any failed read.
  const read = async () => {
    const c = await linked()
    if (!reader || reader.boxId !== c.boxId || reader.access.expiresAt - READ_MARGIN_MS < now()) {
      const access = await c.backupReadAccess()
      reader = { boxId: c.boxId, access, bucket: bucket(access) }
    }
    return reader
  }
  const withReader = async <T>(fn: (r: Reader) => Promise<T> | T): Promise<T> => {
    try {
      return await fn(await read())
    } catch (err) {
      reader = null
      throw err
    }
  }

  return {
    async put(name, body, size) {
      if (size === undefined) throw new Error('Connect needs to know the size before uploading.')
      const c = await linked()
      const upload = await c.startBackupUpload(name, size)
      await bucket(upload).put(upload.key, body)
      await c.completeBackupUpload(upload.id)
    },
    get: (name) => withReader((r) => r.bucket.get(r.access.prefix + name)),
    size: (name) => withReader((r) => r.bucket.size(r.access.prefix + name)),
    async delete(name) {
      await (await linked()).deleteBackup(name)
    },
    list: () =>
      withReader(async (r) => {
        const copies = await r.bucket.list(r.access.prefix)
        return copies.map((o) => ({ key: o.key.slice(r.access.prefix.length), size: o.size }))
      }),
  }
}
