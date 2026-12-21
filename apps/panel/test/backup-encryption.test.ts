import { describe, expect, it } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { Decrypter } from 'age-encryption'
import { openDb, schema, type Db } from '../server/db'
import { OffsiteService, sealer, type ObjectStore } from '../server/backups/offsite'
import { BackupKeys, breathing, encryptStream, parseKit } from '../server/backups/encryption'
import { getSetting } from '../server/settings'

const seal = sealer(async () => 'ab'.repeat(32))

function bucket() {
  const objects = new Map<string, Uint8Array<ArrayBuffer>>()
  const store: ObjectStore = {
    async put(key, body) {
      objects.set(key, new Uint8Array(await new Response(body).arrayBuffer()))
    },
    async get(key) {
      const o = objects.get(key)
      if (!o) throw new Error('NoSuchKey')
      return new Blob([o]).stream()
    },
    async delete(key) {
      objects.delete(key)
    },
    async size(key) {
      return objects.get(key)?.byteLength ?? null
    },
  }
  return { store, objects }
}

function panel(db: Db = openDb(':memory:')) {
  const dir = mkdtempSync(join(tmpdir(), 'ft-enc-'))
  const b = bucket()
  const keys = new BackupKeys({ db, seal: seal.seal, unseal: seal.unseal })
  const offsite = new OffsiteService({
    db,
    store: () => b.store,
    seal: seal.seal,
    unseal: seal.unseal,
    localPath: (row) => join(dir, row.server, row.file),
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
  const backup = (file: string, body: string | Uint8Array) => {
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
  const useTarget = (id: number) => db.update(schema.servers).set({ offsiteTarget: id }).run()
  return { db, dir, bucket: b, keys, offsite, backup, row, useTarget }
}

const input = {
  name: 'b2',
  endpoint: 'https://s3.example.com',
  region: 'auto',
  bucket: 'mc-backups',
  prefix: 'flytower',
  accessKeyId: 'key',
  secretAccessKey: 'shh-secret',
}

describe('backup encryption', () => {
  it('makes one post-quantum key pair, sealed, when the first encrypted target is added', async () => {
    const { offsite, keys, db } = panel()
    expect(keys.state()).toBeNull()
    await offsite.addTarget({ ...input, name: 'plain' })
    expect(keys.state()).toBeNull()
    const first = await offsite.addTarget({ ...input, encrypt: true })
    expect(first.keyMade).toBe(true)
    const state = keys.state()!
    expect(state.publicKey).toStartWith('age1pq1')
    expect(state.kitAt).toBeNull()
    const stored = getSetting(db, 'backups.key')!
    expect(stored.secretSealed).not.toContain('AGE-SECRET-KEY')
    const second = await offsite.addTarget({ ...input, name: 'r2', encrypt: true })
    expect(second.keyMade).toBe(false)
    expect(keys.state()!.publicKey).toBe(state.publicKey)
  })

  it('uploads an age file that the key opens, and restores it', async () => {
    const { offsite, keys, backup, row, bucket, useTarget, dir } = panel()
    const { id } = await offsite.addTarget({ ...input, encrypt: true })
    useTarget(id)
    const world = crypto.getRandomValues(new Uint8Array(150_000))
    const b = backup('survival-1.tar.zst', world)
    offsite.queue(b)
    await offsite.kick()
    expect(row(b.id)).toMatchObject({
      offsiteState: 'done',
      offsiteEncrypted: true,
      offsiteKey: 'flytower/survival/survival-1.tar.zst.age',
    })
    const ct = bucket.objects.get('flytower/survival/survival-1.tar.zst.age')!
    expect(new TextDecoder().decode(ct.subarray(0, 21))).toBe('age-encryption.org/v1')
    expect(new TextDecoder().decode(ct.subarray(0, 400))).toContain('mlkem768x25519')

    // The kit alone opens it, as `age -d -i kit.txt` would.
    const d = new Decrypter()
    d.addIdentity(parseKit(await keys.kit('Test panel')))
    const plain = new Uint8Array(
      await new Response(await d.decrypt(new Blob([ct]).stream())).arrayBuffer(),
    )
    expect(Buffer.compare(plain, world)).toBe(0)

    const path = join(dir, 'survival', 'survival-1.tar.zst')
    await Bun.file(path).delete()
    await offsite.fetch(row(b.id))
    expect(Buffer.compare(readFileSync(path), world)).toBe(0)
  })

  it('keeps plain and encrypted copies side by side when encryption is switched on', async () => {
    const { offsite, backup, row, bucket, useTarget, dir } = panel()
    const { id } = await offsite.addTarget(input)
    useTarget(id)
    const old = backup('survival-1.tar.zst', 'old world')
    offsite.queue(old)
    await offsite.kick()
    expect((await offsite.setEncrypt(id, true)).keyMade).toBe(true)
    const neu = backup('survival-2.tar.zst', 'new world')
    offsite.queue(neu)
    await offsite.kick()
    expect([...bucket.objects.keys()].sort()).toEqual([
      'flytower/survival/survival-1.tar.zst',
      'flytower/survival/survival-2.tar.zst.age',
    ])
    expect(row(old.id).offsiteEncrypted).toBe(false)
    for (const [b, text] of [
      [old, 'old world'],
      [neu, 'new world'],
    ] as const) {
      const path = join(dir, 'survival', b.file)
      await Bun.file(path).delete()
      await offsite.fetch(row(b.id))
      expect(readFileSync(path, 'utf8')).toBe(text)
    }
    // Deleting goes by the stored key, .age included.
    await offsite.removeCopy(row(neu.id))
    expect(bucket.objects.has('flytower/survival/survival-2.tar.zst.age')).toBe(false)
  })

  it('refuses a tampered copy and leaves nothing behind', async () => {
    const { offsite, backup, row, bucket, useTarget, dir } = panel()
    const { id } = await offsite.addTarget({ ...input, encrypt: true })
    useTarget(id)
    const b = backup('survival-1.tar.zst', 'x'.repeat(100_000))
    offsite.queue(b)
    await offsite.kick()
    const key = row(b.id).offsiteKey!
    const ct = bucket.objects.get(key)!
    ct[ct.length - 20]! ^= 1
    const path = join(dir, 'survival', 'survival-1.tar.zst')
    await Bun.file(path).delete()
    await expect(offsite.fetch(row(b.id))).rejects.toThrow("couldn't be decrypted")
    expect(existsSync(path)).toBe(false)
    expect(existsSync(`${path}.download`)).toBe(false)
  })

  it('explains a missing key, and a rebuilt panel restores with the recovery kit', async () => {
    const first = panel()
    const { id } = await first.offsite.addTarget({ ...input, encrypt: true })
    first.useTarget(id)
    const b = first.backup('survival-1.tar.zst', 'precious world')
    first.offsite.queue(b)
    await first.offsite.kick()
    const kit = await first.keys.kit('Old panel')
    expect(first.keys.state()!.kitAt).not.toBeNull()
    expect(kit).toContain('age -d -i')

    // A new machine, pointed at the same bucket, with the row as #67 would bring it back.
    const second = panel()
    second.bucket.objects = first.bucket.objects
    second.bucket.store.get = first.bucket.store.get
    const { id: id2 } = await second.offsite.addTarget(input)
    const copy = { ...first.row(b.id), offsiteTarget: id2 }
    await expect(second.offsite.fetch(copy)).rejects.toThrow("doesn't have its key")
    await second.keys.import(kit)
    expect(second.keys.state()).toMatchObject({
      publicKey: first.keys.state()!.publicKey,
      imported: true,
    })
    await second.offsite.fetch(copy)
    expect(readFileSync(join(second.dir, 'survival', b.file), 'utf8')).toBe('precious world')
  })

  it('keeps the first key when two requests make one at once', async () => {
    const { keys } = panel()
    const [a, b, c] = await Promise.all([keys.ensure(), keys.ensure(), keys.ensure()])
    expect(new Set([a.publicKey, b.publicKey, c.publicKey]).size).toBe(1)
    expect([a, b, c].filter((r) => r.made)).toHaveLength(1)
    expect(keys.state()!.publicKey).toBe(a.publicKey)
    // An import racing a made key doesn't replace it either.
    const other = panel()
    await other.keys.ensure()
    const fresh = panel()
    const [made, imported] = await Promise.allSettled([
      fresh.keys.ensure(),
      fresh.keys.import(await other.keys.kit('x')),
    ])
    const kept = fresh.keys.state()!.publicKey
    if (imported.status === 'rejected') {
      expect(made.status === 'fulfilled' && made.value.publicKey).toBe(kept)
    } else {
      expect(kept).toBe(other.keys.state()!.publicKey)
    }
  })

  it('tells a failed download or a full disk apart from a bad copy', async () => {
    const { offsite, backup, row, bucket, useTarget, dir } = panel()
    const { id } = await offsite.addTarget({ ...input, encrypt: true })
    useTarget(id)
    const b = backup('survival-1.tar.zst', 'y'.repeat(200_000))
    offsite.queue(b)
    await offsite.kick()
    const path = join(dir, 'survival', 'survival-1.tar.zst')
    await Bun.file(path).delete()

    // The connection drops part way through.
    const get = bucket.store.get
    bucket.store.get = async (key) => {
      const all = new Uint8Array(await new Response(await get(key)).arrayBuffer())
      let sent = false
      return new ReadableStream<Uint8Array>({
        pull(c) {
          if (!sent) {
            sent = true
            c.enqueue(all.subarray(0, 100_000))
          } else c.error(new Error('socket hang up'))
        },
      })
    }
    await expect(offsite.fetch(row(b.id))).rejects.toThrow(
      'Downloading the off-site copy failed: socket hang up',
    )
    expect(existsSync(`${path}.download`)).toBe(false)
    bucket.store.get = get

    // This machine can't write the file.
    mkdirSync(`${path}.download`)
    await expect(offsite.fetch(row(b.id))).rejects.toThrow('Saving the downloaded copy')
  })

  it('never replaces a key, and rejects text without one', async () => {
    const { keys } = panel()
    await expect(keys.import('hello')).rejects.toThrow("doesn't contain a backup key")
    await keys.ensure()
    const other = panel()
    await other.keys.ensure()
    await expect(keys.import(await other.keys.kit('x'))).rejects.toThrow('already has a backup key')
  })
})

describe('breathing', () => {
  it('lets timers run while a long copy is encrypted', async () => {
    const keys = new BackupKeys({ db: openDb(':memory:'), seal: seal.seal, unseal: seal.unseal })
    const { publicKey } = await keys.ensure()
    const chunk = new Uint8Array(1024 * 1024)
    let sent = 0
    const plain = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent >= 64) return c.close()
        sent++
        c.enqueue(chunk)
      },
    })
    let ticks = 0
    const timer = setInterval(() => ticks++, 1)
    const reader = breathing(await encryptStream(plain, publicKey)).getReader()
    let bytes = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.length
    }
    clearInterval(timer)
    expect(bytes).toBeGreaterThan(64 * 1024 * 1024)
    expect(ticks).toBeGreaterThan(0)
  })
})
