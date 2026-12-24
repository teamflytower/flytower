import { describe, expect, it } from 'bun:test'
import {
  TELEMETRY_ERRORS_PER_DAY,
  TelemetryReport,
  errorSignature,
  telemetryChannel,
} from '@flytower/protocol'
import { openDb, schema, type Db } from '../server/db'
import { setSetting } from '../server/settings'
import { TelemetryService, shortStack, type UsageFacts } from '../server/telemetry/service'
import { featuresInUse, osWord, usageFacts } from '../server/telemetry/usage'

const URL_ = 'https://api.example.test/v1/telemetry'

const facts: UsageFacts = {
  version: '2026.12.4',
  channel: 'stable',
  agent: '2026.12.4',
  os: 'debian 13',
  arch: 'x64',
  cores: 4,
  memoryGb: 8,
  servers: [{ type: 'fabric', minecraft: '26.3', loader: '0.17.2', java: 21 }],
  features: ['map'],
  crashes: 0,
  failedJobs: 0,
}

function setup(opts: { url?: string; version?: string; status?: number } = {}) {
  const db = openDb(':memory:')
  // oxlint-disable-next-line typescript/no-explicit-any
  const sent: { url: string; body: any }[] = []
  let now = Date.parse('2026-12-23T12:00:00Z')
  const timers: (() => void)[] = []
  let version = opts.version ?? '2026.12.4'
  const t = new TelemetryService({
    db,
    url: () => opts.url ?? URL_,
    version: () => version,
    usage: async () => ({ ...facts, version }),
    scrub: (texts) => texts.map((x) => x.replaceAll('survival', 'server-1')),
    fetch: async (url, init) => {
      sent.push({ url, body: JSON.parse(String(init?.body)) })
      return new Response(null, { status: opts.status ?? 202 })
    },
    now: () => now,
    schedule: (fn) => timers.push(fn),
  })
  return {
    db,
    t,
    sent,
    timers,
    advance: (ms: number) => (now += ms),
    setVersion: (v: string) => (version = v),
  }
}

const settle = () => new Promise((r) => setTimeout(r, 0))

describe('switches', () => {
  it('sends nothing while off', async () => {
    const { t, sent } = setup()
    await t.start()
    await t.tick()
    t.record({ source: 'panel', type: 'Error', message: 'x', stack: '', route: '' })
    await t.flush()
    expect(sent).toEqual([])
    expect(t.settings()).toMatchObject({ usage: false, errors: false, id: null })
  })

  it('makes an id and sends a first summary when usage goes on', async () => {
    const { t, sent } = setup()
    t.set({ usage: true })
    await settle()
    await settle()
    expect(t.settings().id).toMatch(/^[0-9a-f]{32}$/)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.url).toBe(URL_)
    expect(TelemetryReport.parse(sent[0]!.body)).toMatchObject({ kind: 'usage', reason: 'daily' })
    expect(t.log()[0]).toMatchObject({ kind: 'usage', status: 202 })
  })

  it('is unavailable in a build without an endpoint', async () => {
    const { t, sent } = setup({ url: '' })
    expect(t.available()).toBe(false)
    t.set({ usage: true })
    await t.tick()
    expect(sent).toEqual([])
  })
})

describe('usage statistics', () => {
  it('goes once a day, and once after an update', async () => {
    const s = setup()
    s.t.set({ usage: true })
    await settle()
    await settle()
    await s.t.tick()
    expect(s.sent).toHaveLength(1)
    s.advance(23 * 60 * 60_000 + 45 * 60_000)
    await s.t.tick()
    expect(s.sent).toHaveLength(2)
    s.setVersion('2026.12.5')
    await s.t.start()
    expect(s.sent).toHaveLength(3)
    expect(s.sent[2]!.body).toMatchObject({ reason: 'update', version: '2026.12.5' })
    // Started again on the same version: not due, so nothing.
    await s.t.start()
    expect(s.sent).toHaveLength(3)
  })

  it('tries again next hour when Flytower could not take it', async () => {
    const s = setup({ status: 503 })
    s.t.set({ usage: true })
    await settle()
    await settle()
    await s.t.tick()
    expect(s.sent).toHaveLength(2)
    expect(s.t.log()[0]!.status).toBe(503)
  })

  it('keeps only the last 10 sends', async () => {
    const s = setup()
    s.t.set({ usage: true })
    for (let i = 0; i < 12; i++) await s.t.sendUsage('daily')
    expect(s.t.log()).toHaveLength(10)
  })
})

describe('error reports', () => {
  const error = (message = 'port 25566 in use on survival') => ({
    source: 'panel' as const,
    type: 'Error',
    message,
    stack: 'at go (server/utils/servers.ts:40:7)',
    route: '/api/servers/survival/start',
  })

  it('scrubs, batches a burst and counts repeats', async () => {
    const s = setup()
    s.t.set({ errors: true })
    s.t.record(error())
    s.t.record(error('port 25567 in use on survival'))
    expect(s.timers).toHaveLength(1)
    s.timers[0]!()
    await settle()
    await settle()
    expect(s.sent).toHaveLength(1)
    const body = TelemetryReport.parse(s.sent[0]!.body)
    expect(body.kind).toBe('errors')
    if (body.kind !== 'errors') return
    expect(body.errors).toHaveLength(1)
    expect(body.errors[0]).toMatchObject({ count: 2, version: '2026.12.4' })
    expect(body.errors[0]!.message).not.toContain('survival')
    expect(body.errors[0]!.route).toBe('/api/servers/server-1/start')
  })

  it('sends at most 20 different errors a day, but repeats of those still count', async () => {
    const s = setup()
    s.t.set({ errors: true })
    for (let i = 0; i < TELEMETRY_ERRORS_PER_DAY + 5; i++) {
      s.t.record({ ...error(), type: `Error${String.fromCharCode(65 + i)}` })
    }
    await s.t.flush()
    expect(s.sent.at(-1)!.body.errors).toHaveLength(TELEMETRY_ERRORS_PER_DAY)
    s.t.record({ ...error(), type: 'ErrorA' })
    s.t.record({ ...error(), type: 'ErrorZ' })
    await s.t.flush()
    expect(s.sent.at(-1)!.body.errors.map((e: { type: string }) => e.type)).toEqual(['ErrorA'])
    // A new day starts the count again.
    s.advance(24 * 60 * 60_000)
    s.t.record({ ...error(), type: 'ErrorZ' })
    await s.t.flush()
    expect(s.sent.at(-1)!.body.errors.map((e: { type: string }) => e.type)).toEqual(['ErrorZ'])
  })

  it('records nothing with error reports off', async () => {
    const s = setup()
    s.t.set({ usage: true })
    s.t.record(error())
    expect(s.t.pendingErrors()).toEqual([])
  })
})

describe('delete what was sent', () => {
  it('asks Flytower to delete under the id, then starts a new id', async () => {
    const s = setup()
    s.t.set({ errors: true })
    const id = s.t.settings().id
    const res = await s.t.deleteSent()
    expect(res.ok).toBe(true)
    expect(s.sent.at(-1)).toEqual({ url: `${URL_}/delete`, body: { id } })
    expect(s.t.settings().id).not.toBe(id)
    expect(s.t.settings().id).toMatch(/^[0-9a-f]{32}$/)
  })

  it('with both off, leaves no id', async () => {
    const s = setup()
    s.t.set({ errors: true })
    s.t.set({ errors: false })
    await s.t.deleteSent()
    expect(s.t.settings().id).toBeNull()
  })

  it('keeps the id when Flytower could not delete', async () => {
    const s = setup({ status: 500 })
    s.t.set({ errors: true })
    const id = s.t.settings().id
    expect((await s.t.deleteSent()).ok).toBe(false)
    expect(s.t.settings().id).toBe(id)
  })
})

describe('usage facts', () => {
  const addServer = (db: Db, name: string, over: object = {}) =>
    db
      .insert(schema.servers)
      .values({
        name,
        displayName: name,
        loader: 'fabric',
        mcVersion: '26.3',
        loaderVersion: '0.17.2',
        javaMajor: 21,
        memoryMb: 4096,
        port: 25565,
        rconPort: 25575,
        rconPassword: 'secret-pass',
        hostname: 'survival.example.com',
        eulaAcceptedAt: new Date(),
        ...over,
      } as typeof schema.servers.$inferInsert)
      .run()

  it('hold versions and counts, never names, addresses or secrets', () => {
    const db = openDb(':memory:')
    addServer(db, 'survival', { map: { enabled: true } })
    const u = usageFacts(db, {
      version: '2026.12.4',
      agent: '2026.12.4',
      osRelease: 'PRETTY_NAME="Debian GNU/Linux 13 (trixie)"\nID=debian\nVERSION_ID="13"\n',
      arch: 'x64',
      cores: 4,
      memoryBytes: 8.2 * 1024 ** 3,
      now: Date.now(),
    })
    expect(u).toMatchObject({
      os: 'debian 13',
      memoryGb: 8,
      servers: [{ type: 'fabric', minecraft: '26.3', loader: '0.17.2', java: 21 }],
    })
    expect(u.features).toContain('map')
    expect(u.features).toContain('hostnames')
    const text = JSON.stringify(u)
    for (const word of ['survival', 'example.com', 'secret-pass', 'trixie']) {
      expect(text).not.toContain(word)
    }
    expect(
      TelemetryReport.safeParse({
        schema: 1,
        kind: 'usage',
        id: 'a'.repeat(32),
        reason: 'daily',
        ...u,
      }).success,
    ).toBe(true)
  })

  it('counts features from settings too', () => {
    const db = openDb(':memory:')
    setSetting(db, 'experiments', { enabled: true })
    expect(featuresInUse(db)).toEqual(['experiments'])
  })

  it('reads the OS short name', () => {
    expect(osWord('ID=ubuntu\nVERSION_ID="24.04"')).toBe('ubuntu 24.04')
    expect(osWord(null)).toBe('linux')
  })
})

describe('helpers', () => {
  it('cuts stack paths to the part inside Flytower', () => {
    const stack = [
      'TypeError: Cannot read properties of undefined',
      '    at start (/opt/flytower/panel/.output/server/chunks/routes/start.mjs:41:18)',
      '    at file:///home/matt/flytower/node_modules/h3/dist/index.mjs:1:2',
      '    at x (/some/where/else.js:3:4)',
    ].join('\n')
    expect(shortStack(stack)).toBe(
      [
        'at start (.output/server/chunks/routes/start.mjs:41:18)',
        'at node_modules/h3/dist/index.mjs:1:2',
        'at x (else.js:3:4)',
      ].join('\n'),
    )
  })

  it('channels and signatures', () => {
    expect(telemetryChannel('2026.12.4')).toBe('stable')
    expect(telemetryChannel('2026.12.4-pr.480.1')).toBe('pr')
    const e = { source: 'panel' as const, type: 'E', message: 'port 1', stack: '' }
    expect(errorSignature(e)).toBe(errorSignature({ ...e, message: 'port 2' }))
  })
})
