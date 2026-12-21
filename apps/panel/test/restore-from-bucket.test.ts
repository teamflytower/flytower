import { describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, schema } from '../server/db'
import { OffsiteService, sealer, type ObjectStore } from '../server/backups/offsite'
import { BackupKeys, encryptStream, plainSize, recoveryKit } from '../server/backups/encryption'

// A rebuilt machine finding the copies its old install made, so they can be restored.

function bucket() {
  const objects = new Map<string, Uint8Array<ArrayBuffer>>()
  const store: ObjectStore = {
    async put(key, body) {
      objects.set(key, new Uint8Array(await new Response(body).arrayBuffer()))
    },
    async get(key) {
      return new Blob([objects.get(key)!]).stream()
    },
    async delete(key) {
      objects.delete(key)
    },
    async size(key) {
      return objects.get(key)?.byteLength ?? null
    },
    async list(prefix = '') {
      return [...objects]
        .filter(([k]) => k.startsWith(prefix))
        .map(([key, o]) => ({ key, size: o.byteLength }))
    },
  }
  return { store, objects }
}

const seal = sealer(async () => 'ab'.repeat(32))
const bytes = (text: string) => new TextEncoder().encode(text)

async function setup() {
  const db = openDb(':memory:')
  const dir = mkdtempSync(join(tmpdir(), 'ft-restore-'))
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
  const target = db
    .insert(schema.backupTargets)
    .values({
      name: 'b2',
      endpoint: 'https://s3.example',
      bucket: 'mine',
      prefix: 'flytower',
      accessKeyId: 'k',
      secretSealed: await seal.seal('s'),
    })
    .returning()
    .get()
  const backups = () => db.select().from(schema.backups).all()
  return { db, dir, b, keys, offsite, target, backups }
}

describe('finding copies in a target', () => {
  it('lists plain copies as off-site only backups, once', async () => {
    const s = await setup()
    const plain = 'world bytes '.repeat(50)
    s.b.objects.set('flytower/survival/survival-20261220T030000Z-scheduled.tar.zst', bytes(plain))
    s.b.objects.set('flytower/survival/survival-20261221T120000Z-manual.tar.zst', bytes('x'))
    // Not backups: ignored.
    s.b.objects.set('flytower/.flytower-test-1', bytes('flytower'))
    s.b.objects.set('flytower/survival/notes.txt', bytes('hi'))
    s.b.objects.set('flytower/creative/survival-20261221T120000Z.tar.zst', bytes('wrong folder'))
    s.b.objects.set('other/survival/survival-20261221T120000Z.tar.zst', bytes('other prefix'))

    expect(await s.offsite.discover(s.target.id)).toEqual({ found: 2, added: 2, skipped: 0 })
    const [first] = s.backups()
    expect(first).toMatchObject({
      server: 'survival',
      file: 'survival-20261220T030000Z-scheduled.tar.zst',
      bytes: plain.length,
      kind: 'scheduled',
      offsiteState: 'done',
      offsiteTarget: s.target.id,
      offsiteKey: 'flytower/survival/survival-20261220T030000Z-scheduled.tar.zst',
      offsiteEncrypted: false,
    })
    expect(first!.createdAt.toISOString()).toBe('2026-12-20T03:00:00.000Z')

    expect(await s.offsite.discover(s.target.id)).toEqual({ found: 2, added: 0, skipped: 0 })
    await s.offsite.fetch(first!)
    expect(readFileSync(join(s.dir, 'survival', first!.file), 'utf8')).toBe(plain)
  })

  it('sizes encrypted copies with the key from the recovery kit, and restores them', async () => {
    const s = await setup()
    const { publicKey } = await s.keys.ensure()
    const plain = 'x'.repeat(200_000)
    const sealed = await encryptStream(new Blob([plain]).stream(), publicKey)
    const key = 'flytower/survival/survival-20261221T120000Z-manual.tar.zst.age'
    s.b.objects.set(key, new Uint8Array(await new Response(sealed).arrayBuffer()))

    expect(await s.offsite.discover(s.target.id)).toEqual({ found: 1, added: 1, skipped: 0 })
    const [row] = s.backups()
    expect(row).toMatchObject({ bytes: plain.length, offsiteEncrypted: true })
    await s.offsite.fetch(row!)
    expect(readFileSync(join(s.dir, 'survival', row!.file), 'utf8')).toBe(plain)
  })

  it('adds each copy once when two searches run at the same time', async () => {
    const s = await setup()
    const { publicKey } = await s.keys.ensure()
    const sealed = await encryptStream(new Blob(['world']).stream(), publicKey)
    s.b.objects.set(
      'flytower/survival/survival-20261221T120000Z-manual.tar.zst.age',
      new Uint8Array(await new Response(sealed).arrayBuffer()),
    )
    const results = await Promise.all([
      s.offsite.discover(s.target.id),
      s.offsite.discover(s.target.id),
    ])
    expect(results.map((r) => r.added).sort()).toEqual([0, 1])
    expect(s.backups()).toHaveLength(1)
  })

  it('skips encrypted copies it has no key for', async () => {
    const s = await setup()
    const other = await setup()
    const { publicKey } = await other.keys.ensure()
    const sealed = await encryptStream(new Blob(['secret']).stream(), publicKey)
    s.b.objects.set(
      'flytower/survival/survival-20261221T120000Z-manual.tar.zst.age',
      new Uint8Array(await new Response(sealed).arrayBuffer()),
    )
    // No key at all here yet.
    expect(await s.offsite.discover(s.target.id)).toEqual({ found: 1, added: 0, skipped: 1 })
    // A key, but not the one the copy was made with.
    await s.keys.ensure()
    expect(await s.offsite.discover(s.target.id)).toMatchObject({ added: 0, skipped: 1 })
    expect(s.backups()).toEqual([])
  })

  it("says so when the storage can't list", async () => {
    const s = await setup()
    delete s.b.store.list
    await expect(s.offsite.discover(s.target.id)).rejects.toThrow("can't list")
  })
})

describe('plain sizes of encrypted copies', () => {
  it('inverts the encrypted size exactly, across chunk boundaries', async () => {
    const db = openDb(':memory:')
    const keys = new BackupKeys({ db, seal: seal.seal, unseal: seal.unseal })
    const { publicKey } = await keys.ensure()
    const sizer = await encryptStream(new Blob([]).stream(), publicKey)
    for (const n of [0, 1, 65_535, 65_536, 65_537, 10 * 65_536, 123_456_789]) {
      expect(await plainSize(sizer.size(n), publicKey)).toBe(n)
    }
    expect(await plainSize(3, publicKey)).toBeNull()
  })
})

describe('the recovery kit', () => {
  it('carries the Connect recovery code when there is one', () => {
    const base = {
      panelName: 'Panel',
      publicKey: 'age1pq',
      secret: 'AGE-SECRET-KEY-PQ-1ABC',
      createdAt: '2026-12-21T00:00:00.000Z',
      at: new Date('2026-12-21T12:00:00Z'),
    }
    expect(recoveryKit(base)).not.toContain('Connect recovery code')
    const kit = recoveryKit({ ...base, connectRecoveryCode: 'ABCD-EFGH-JKLM' })
    expect(kit).toContain('# Flytower Connect recovery code: ABCD-EFGH-JKLM')
    // Still a valid age identity file: every other line is a comment.
    expect(kit.split('\n').filter((l) => l && !l.startsWith('#'))).toEqual([
      'AGE-SECRET-KEY-PQ-1ABC',
    ])
  })
})
