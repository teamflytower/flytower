import { describe, expect, it } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { openDb, schema } from '../server/db'
import { OffsiteError, OffsiteService, sealer } from '../server/backups/offsite'
import { BackupKeys } from '../server/backups/encryption'
import { connectStore, type Bucket } from '../server/connect/store'
import { ConnectError, type ConnectClient } from '../server/connect/client'
import type { BucketAccess } from '../server/connect/protocol'

/** Connect's side: a ledger of uploads and one bucket, with keys that reach what they name. */
function fakeConnect(limitBytes = 1e9) {
  const objects = new Map<string, Uint8Array>()
  const calls: string[] = []
  let reads = 0
  let clock = 1_000_000
  let prefix = 'boxes/box_1/'
  /** Keys Connect has ended early: the bucket refuses them. */
  let ended = 0
  const access = (
    scope: string,
    expiresAt = clock + 3_600_000,
  ): BucketAccess & { scope: string } => ({
    accessKeyId: 'k',
    secretAccessKey: 's',
    sessionToken: 't',
    endpoint: 'https://bucket.example',
    region: 'auto',
    bucket: 'backups',
    expiresAt,
    scope,
  })
  const used = () => [...objects.values()].reduce((n, o) => n + o.byteLength, 0)
  const uploads = new Map<string, { key: string; size: number }>()
  const client = {
    boxId: 'box_1',
    async startBackupUpload(name: string, size: number) {
      calls.push(`start ${name} ${size}`)
      if (used() + size > limitBytes) {
        throw new ConnectError(409, 'Your backup storage is full.')
      }
      const id = `bko_${uploads.size + 1}`
      uploads.set(id, { key: prefix + name, size })
      return { ...access(prefix + name), id, key: prefix + name }
    },
    async completeBackupUpload(id: string) {
      calls.push(`complete ${id}`)
      const u = uploads.get(id)!
      return { name: u.key, size: objects.get(u.key)?.byteLength ?? 0 }
    },
    async backupReadAccess() {
      reads++
      return { ...access(prefix), prefix }
    },
    async deleteBackup(name: string) {
      calls.push(`delete ${name}`)
      objects.delete(prefix + name)
      return { deleted: true, deleteAfter: null }
    },
    async backupUsage() {
      return { usedBytes: used(), limitBytes }
    },
  } as unknown as ConnectClient
  /** A bucket that only does what the keys it was opened with allow. */
  const bucket = (a: BucketAccess): Bucket => {
    const scope = (a as BucketAccess & { scope: string }).scope
    const allowed = (key: string) => {
      if (a.expiresAt < clock || a.expiresAt <= ended) throw new Error('ExpiredToken')
      if (scope.endsWith('/') ? !key.startsWith(scope) : key !== scope)
        throw new Error('AccessDenied')
    }
    return {
      async put(key, body) {
        allowed(key)
        objects.set(key, new Uint8Array(await new Response(body).arrayBuffer()))
      },
      get(key) {
        allowed(key)
        return new Blob([objects.get(key)! as Uint8Array<ArrayBuffer>]).stream()
      },
      async size(key) {
        allowed(key)
        return objects.get(key)?.byteLength ?? null
      },
      async list(p) {
        allowed(p)
        return [...objects]
          .filter(([k]) => k.startsWith(p))
          .map(([key, o]) => ({ key, size: o.byteLength }))
      },
    }
  }
  return {
    client,
    bucket,
    objects,
    calls,
    reads: () => reads,
    tick: (ms: number) => (clock += ms),
    /** Unlinked and linked again as another box. */
    relink: (boxId: string) => {
      client.boxId = boxId
      prefix = `boxes/${boxId}/`
    },
    /** Ends every key handed out so far. */
    endKeys: () => (ended = clock + 3_600_000),
    now: () => clock,
  }
}

const seal = sealer(async () => 'ab'.repeat(32))

function setup(limitBytes?: number) {
  const db = openDb(':memory:')
  const dir = mkdtempSync(join(tmpdir(), 'ft-connect-'))
  const connect = fakeConnect(limitBytes)
  let linked = true
  const store = connectStore(
    async () => (linked ? connect.client : null),
    connect.bucket,
    connect.now,
  )
  const keys = new BackupKeys({ db, seal: seal.seal, unseal: seal.unseal })
  const offsite = new OffsiteService({
    db,
    store: (_t, kind) => {
      if (kind !== 'connect') throw new Error(`expected the connect kind, not ${kind}`)
      return store
    },
    seal: seal.seal,
    unseal: seal.unseal,
    localPath: (row) => join(dir, row.server, row.file),
    backoffMs: [],
    keys,
  })
  db.insert(schema.servers)
    .values({
      name: 'survival',
      displayName: 'Survival',
      loader: 'vanilla',
      mcVersion: '26.3',
      javaMajor: 25,
      memoryMb: 2048,
      port: 25565,
      rconPort: 35575,
      rconPassword: 'x',
      eulaAcceptedAt: new Date(),
    })
    .run()
  const backup = (file: string, body = 'archive bytes '.repeat(100)) => {
    mkdirSync(join(dir, 'survival'), { recursive: true })
    writeFileSync(join(dir, 'survival', file), body)
    return db
      .insert(schema.backups)
      .values({ server: 'survival', file, bytes: body.length, kind: 'manual' })
      .returning()
      .get()
  }
  const row = (id: number) =>
    db.select().from(schema.backups).where(eq(schema.backups.id, id)).get()!
  const useTarget = async () => {
    const t = await offsite.addConnectTarget()
    db.update(schema.servers).set({ offsiteTarget: t.id }).run()
    return t
  }
  return {
    db,
    dir,
    connect,
    store,
    offsite,
    backup,
    row,
    useTarget,
    unlink: () => (linked = false),
  }
}

const FILE = 'survival-20261221T120000Z-manual.tar.zst'

describe('Flytower Connect as a backup target', () => {
  it('is always encrypted and makes the backup key', async () => {
    const { offsite, useTarget } = setup()
    const t = await useTarget()
    expect(t.keyMade).toBe(true)
    expect(offsite.targets()).toMatchObject([
      { name: 'Flytower Connect', kind: 'connect', encrypt: true },
    ])
    await expect(offsite.setEncrypt(t.id, false)).rejects.toThrow(OffsiteError)
    await expect(offsite.addConnectTarget('Again')).rejects.toThrow('already a target')
  })

  it('uploads an encrypted copy with its exact size, and restores it', async () => {
    const s = setup()
    await s.useTarget()
    const b = s.backup(FILE)
    s.offsite.queue(b)
    await s.offsite.kick()
    const done = s.row(b.id)
    expect(done).toMatchObject({ offsiteState: 'done', offsiteKey: `survival/${FILE}.age` })
    const stored = s.connect.objects.get(`boxes/box_1/survival/${FILE}.age`)!
    // Asked for the encrypted size up front, which is what arrived.
    expect(s.connect.calls).toEqual([
      `start survival/${FILE}.age ${stored.byteLength}`,
      'complete bko_1',
    ])
    expect(stored.byteLength).toBeGreaterThan(b.bytes)
    expect(new TextDecoder().decode(stored)).not.toContain('archive bytes')

    await Bun.file(join(s.dir, 'survival', FILE)).delete()
    await s.offsite.fetch(done)
    expect(await Bun.file(join(s.dir, 'survival', FILE)).text()).toBe('archive bytes '.repeat(100))
  })

  it('reuses read keys until shortly before they run out', async () => {
    const s = setup()
    await s.useTarget()
    s.connect.objects.set('boxes/box_1/survival/a.age', new Uint8Array(3))
    await s.store.size('survival/a.age')
    await s.store.size('survival/a.age')
    expect(s.connect.reads()).toBe(1)
    s.connect.tick(56 * 60_000)
    expect(await s.store.size('survival/a.age')).toBe(3)
    expect(s.connect.reads()).toBe(2)
  })

  it('gets new read keys after a relink as another box, or when the keys stop working', async () => {
    const s = setup()
    s.connect.objects.set('boxes/box_1/survival/a.age', new Uint8Array(3))
    s.connect.objects.set('boxes/box_2/survival/a.age', new Uint8Array(7))
    expect(await s.store.size('survival/a.age')).toBe(3)
    s.connect.relink('box_2')
    expect(await s.store.size('survival/a.age')).toBe(7)
    expect(s.connect.reads()).toBe(2)

    s.connect.endKeys()
    await expect(s.store.size('survival/a.age')).rejects.toThrow('ExpiredToken')
    s.connect.tick(1)
    expect(await s.store.size('survival/a.age')).toBe(7)
    expect(s.connect.reads()).toBe(3)
  })

  it('lists its own copies by name', async () => {
    const s = setup()
    s.connect.objects.set('boxes/box_1/survival/a.age', new Uint8Array(3))
    s.connect.objects.set('boxes/box_1/creative/b.age', new Uint8Array(5))
    expect(await s.store.list!()).toEqual([
      { key: 'survival/a.age', size: 3 },
      { key: 'creative/b.age', size: 5 },
    ])
  })

  it('deletes through Connect, not with bucket keys', async () => {
    const s = setup()
    await s.useTarget()
    const b = s.backup(FILE)
    s.offsite.queue(b)
    await s.offsite.kick()
    await s.offsite.removeCopy(s.row(b.id))
    expect(s.connect.calls.at(-1)).toBe(`delete survival/${FILE}.age`)
    expect(s.connect.objects.size).toBe(0)
  })

  it('says so when the storage is full, and uploads nothing', async () => {
    const s = setup(10)
    await s.useTarget()
    const b = s.backup(FILE)
    s.offsite.queue(b)
    await s.offsite.kick()
    expect(s.row(b.id)).toMatchObject({
      offsiteState: 'failed',
      offsiteError: 'Your backup storage is full.',
    })
    expect(s.connect.objects.size).toBe(0)
  })

  it('fails clearly once the panel is unlinked', async () => {
    const s = setup()
    await s.useTarget()
    s.unlink()
    const b = s.backup(FILE)
    s.offsite.queue(b)
    await s.offsite.kick()
    expect(s.row(b.id).offsiteError).toBe('This panel is not linked to Flytower Connect.')
    expect(existsSync(join(s.dir, 'survival', FILE))).toBe(true)
  })
})
