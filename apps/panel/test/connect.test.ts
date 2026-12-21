import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import type { ServerWebSocket } from 'bun'
import { openDb } from '../server/db'
import { sealer } from '../server/backups/offsite'
import { ConnectService } from '../server/connect/service'
import { getSetting } from '../server/settings'

// The panel's side of Flytower Connect against a small fake of its API: link with a code,
// keep a session, take entitlements and hostnames from it, and unlink either way.

type Socket = ServerWebSocket<{ kind: 'wait' | 'session' }>

const fake = {
  approved: false,
  recoveryHash: null as string | null,
  unlinked: false,
  recoveryFails: 0,
  tokens: 0,
  wait: null as Socket | null,
  session: null as Socket | null,
}

let server: ReturnType<typeof Bun.serve>
let api: string

beforeAll(() => {
  server = Bun.serve<{ kind: 'wait' | 'session' }>({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req, srv) {
      const url = new URL(req.url)
      const json = (b: unknown, status = 200) => Response.json(b, { status })
      if (url.pathname === '/v1/link' && req.method === 'POST') {
        const body = (await req.json()) as { publicKey: string }
        expect(body.publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/)
        return json({
          deviceCode: 'dev-1',
          userCode: 'BCDF-GHJK',
          verificationUrl: 'https://account.example/link',
          expiresAt: Date.now() + 600_000,
        })
      }
      if (url.pathname === '/v1/link/wait') {
        return srv.upgrade(req, { data: { kind: 'wait' } }) ? undefined : json({}, 400)
      }
      if (url.pathname === '/v1/link/status') {
        return json(
          fake.approved
            ? { status: 'approved', boxId: 'box_1', name: 'nnt', recovered: false }
            : { status: 'pending' },
        )
      }
      if (url.pathname === '/v1/token') {
        if (fake.unlinked) return json({ statusMessage: 'This box is no longer linked' }, 401)
        const { assertion } = (await req.json()) as { assertion: string }
        expect(assertion.split('.')).toHaveLength(3)
        fake.tokens++
        return json({
          accessToken: `tok-${fake.tokens}`,
          expiresAt: Date.now() + 600_000,
          boxId: 'box_1',
          names: ['nnt'],
        })
      }
      if (url.pathname === '/v1/box/recovery-code') {
        if (fake.recoveryFails > 0) {
          fake.recoveryFails--
          return json({ statusMessage: 'try later' }, 503)
        }
        fake.recoveryHash = ((await req.json()) as { codeHash: string }).codeHash
        return json({ ok: true })
      }
      if (url.pathname === '/v1/box/unlink') {
        fake.unlinked = true
        return json({ ok: true })
      }
      if (url.pathname === '/v1/session') {
        expect(req.headers.get('authorization')).toStartWith('Bearer tok-')
        return srv.upgrade(req, { data: { kind: 'session' } }) ? undefined : json({}, 400)
      }
      return json({ statusMessage: 'not found' }, 404)
    },
    websocket: {
      open(ws) {
        if (ws.data.kind === 'wait') fake.wait = ws
        else {
          fake.session = ws
          ws.send(
            JSON.stringify({
              type: 'hello',
              protocol: 1,
              boxId: 'box_1',
              names: ['nnt'],
              hostnames: ['nnt.example.net'],
              entitlements: { hostnames: 5, backup_gb: 25, surprise: 1 },
              reauthBy: Date.now() + 600_000,
            }),
          )
        }
      },
      message() {},
    },
  })
  api = `http://127.0.0.1:${server.port}`
})

afterAll(() => server.stop(true))

async function until<T>(get: () => T | undefined | null | false, what: string): Promise<T> {
  for (let i = 0; i < 250; i++) {
    const v = get()
    if (v) return v
    await Bun.sleep(20)
  }
  throw new Error(`timed out waiting for ${what}`)
}

describe('Flytower Connect', () => {
  const db = openDb(':memory:')
  const seal = sealer(async () => 'ab'.repeat(32))
  const changes: string[] = []
  const connect = new ConnectService({
    db,
    apiUrl: () => api,
    version: () => '2026.12.1',
    seal: seal.seal,
    unseal: seal.unseal,
    onChange: (e) => changes.push(e),
  })

  it('starts unlinked', () => {
    expect(connect.state()).toEqual({
      linked: false,
      linking: null,
      lastOutcome: null,
      error: null,
    })
  })

  it('links once the owner approves the code', async () => {
    const started = await connect.startLink(1)
    expect(started).toMatchObject({
      linked: false,
      linking: { userCode: 'BCDF-GHJK', verificationUrl: 'https://account.example/link' },
    })
    const ws = await until(() => fake.wait, 'the wait socket')
    fake.approved = true
    ws.send(JSON.stringify({ status: 'approved', boxId: 'box_1', name: 'nnt', recovered: false }))
    ws.close()

    await until(() => connect.state().linked, 'linked')
    expect(changes).toEqual(['linked'])
    // The key and recovery code are kept sealed, and Connect has the code's hash.
    const stored = getSetting(db, 'connect.box')!
    expect(stored).toMatchObject({ apiUrl: api, boxId: 'box_1', name: 'nnt' })
    expect(stored.privateKeySealed).toStartWith('v1:')
    const code = (await connect.recoveryCode())!
    expect(code).toMatch(/^([A-Z0-9]{4}-){4}[A-Z0-9]{4}$/)
    expect(fake.recoveryHash).toBe(
      new Bun.CryptoHasher('sha256').update(code.replaceAll('-', '')).digest('hex'),
    )
  })

  it('holds a session and shows what Connect sends', async () => {
    await until(() => {
      const s = connect.state()
      return s.linked && s.online && s.hostnames.length > 0
    }, 'the session')
    expect(connect.state()).toMatchObject({
      linked: true,
      online: true,
      hostnames: ['nnt.example.net'],
      entitlements: { hostnames: 5, backup_gb: 25 },
    })
    // Unknown entitlements are dropped.
    const s = connect.state()
    expect(s.linked && 'surprise' in s.entitlements).toBe(false)
  })

  it('a new service picks the link up from the settings', async () => {
    const again = new ConnectService({
      db,
      apiUrl: () => 'http://elsewhere.invalid',
      version: () => '2026.12.1',
      seal: seal.seal,
      unseal: seal.unseal,
    })
    const client = (await again.linkedClient())!
    expect(client.apiUrl).toBe(api)
    expect(client.boxId).toBe('box_1')
  })

  it('unlinks, telling Connect', async () => {
    expect(await connect.unlink()).toEqual({ reached: true })
    expect(fake.unlinked).toBe(true)
    expect(connect.state().linked).toBe(false)
    expect(getSetting(db, 'connect.box')).toBeUndefined()
  })

  it('forgets the link when Connect says the box was unlinked elsewhere', async () => {
    fake.unlinked = false
    fake.approved = false
    fake.wait = null
    await connect.startLink()
    const ws = await until(() => fake.wait, 'the wait socket')
    fake.approved = true
    ws.send(JSON.stringify({ status: 'approved', boxId: 'box_1', name: 'nnt', recovered: false }))
    ws.close()
    const session = await until(() => connect.state().linked && fake.session, 'the session')
    session.send(JSON.stringify({ type: 'closing', reason: 'unlinked' }))
    await until(() => !connect.state().linked, 'forgotten')
    expect(changes.at(-1)).toBe('unlinked-elsewhere')
    connect.stop()
  })

  it('reports a refused code', async () => {
    fake.wait = null
    fake.approved = false
    await connect.startLink()
    const ws = await until(() => fake.wait, 'the wait socket')
    ws.send(JSON.stringify({ status: 'denied' }))
    ws.close()
    await until(() => {
      const s = connect.state()
      return !s.linked && s.lastOutcome === 'denied'
    }, 'denied')
  })

  it('keeps the link when the recovery code fails to send, and sends it later', async () => {
    connect.stop()
    fake.wait = null
    fake.approved = false
    fake.unlinked = false
    fake.recoveryHash = null
    // Connect can't take the code for now.
    fake.recoveryFails = 1000
    await connect.startLink()
    const ws = await until(() => fake.wait, 'the wait socket')
    fake.approved = true
    ws.send(JSON.stringify({ status: 'approved', boxId: 'box_1', name: 'nnt', recovered: false }))
    ws.close()
    await until(() => connect.state().linked, 'linked')
    await until(() => connect.state().error?.includes('recovery code'), 'a failed send')
    // Not saved with Connect yet: the code is refused rather than handed out.
    await expect(connect.recoveryCode()).rejects.toThrow("isn't saved with Connect yet")
    fake.recoveryFails = 0
    expect(await connect.recoveryCode()).toMatch(/^([A-Z0-9]{4}-){4}[A-Z0-9]{4}$/)
    expect(getSetting(db, 'connect.box')?.recoveryCodeSent).toBe(true)
    expect(fake.recoveryHash).not.toBeNull()
  })

  it("keeps the link when Connect refuses the panel's key", async () => {
    connect.stop()
    fake.unlinked = true
    // A fresh start, with no token kept from before.
    const later = new ConnectService({
      db,
      apiUrl: () => api,
      version: () => '2026.12.1',
      seal: seal.seal,
      unseal: seal.unseal,
    })
    await later.start()
    await until(() => {
      const s = later.state()
      return s.linked && s.error?.includes('refused')
    }, 'the refusal')
    expect(getSetting(db, 'connect.box')).toBeDefined()
    later.stop()
  })
})
