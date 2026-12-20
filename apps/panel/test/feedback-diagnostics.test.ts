import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { AgentError } from '@flytower/protocol'
import { schema } from '../server/db'
import {
  browserOf,
  buildDiagnostics,
  contentLine,
  type DiagnosticsInput,
} from '../server/feedback/diagnostics'
import {
  ErrorRing,
  describeError,
  recordServerError,
  serverErrors,
} from '../server/feedback/errors'
import { Scrubber } from '../server/feedback/scrub'
import { BUILT_IN_ROLES } from '../shared/permissions'
import { KEY_FORBIDDEN } from '../shared/api-keys'
import { TOOLS } from '../server/mcp/tools'
import { createHarness, setGlobals, type Harness, type TestSession } from './helpers/harness'

const input = (over: Partial<DiagnosticsInput> = {}): DiagnosticsInput => ({
  about: {
    version: '1.6.0-beta.2',
    channel: 'beta',
    agent: { kind: 'rust', version: '1.6.0-beta.2' },
    os: 'Debian GNU/Linux 13 (trixie)',
    kernel: '6.12.0',
    arch: 'x64',
    cpus: 4,
    memoryMb: 8 * 1024,
    bun: '1.4.4',
  },
  page: {},
  errors: { browser: [], server: [] },
  server: null,
  logs: { lines: [] },
  ...over,
})

const section = (d: ReturnType<typeof buildDiagnostics>, id: string) =>
  d.sections.find((s) => s.id === id)!

describe('buildDiagnostics', () => {
  test('gives every section in order, with titles and when it was scrubbed', () => {
    const d = buildDiagnostics(input(), new Scrubber(), new Date('2026-12-20T10:00:00Z'))
    expect(d.sections.map((s) => [s.id, s.title, s.defaultOn])).toEqual([
      ['about', 'About Flytower', true],
      ['page', 'This page', true],
      ['errors', 'Recent panel errors', false],
      ['server', 'This server', false],
      ['content', 'Content list', false],
      ['logs', 'Panel and agent log', false],
    ])
    expect(d.scrubbedAt).toBe('2026-12-20T10:00:00.000Z')
    expect(section(d, 'about').text).toContain('Flytower: 1.6.0-beta.2\nUpdate channel: beta')
    expect(section(d, 'about').text).toContain('CPU: x64, 4 cores\nMemory: 8 GB')
  })

  test('errors are on for bugs that have some, never for ideas', () => {
    const errors = {
      browser: [{ at: '2026-12-20T09:00:00Z', message: 'boom', route: '/servers', status: 502 }],
      server: [{ at: '2026-12-20T09:01:00Z', message: 'db locked', route: '/api/x', status: 500 }],
    }
    const bug = buildDiagnostics(input({ kind: 'bug', errors }), new Scrubber())
    expect(section(bug, 'errors')).toMatchObject({ defaultOn: true })
    expect(section(bug, 'errors').text).toBe(
      [
        'In this browser:',
        '2026-12-20T09:00:00Z 502 /servers boom',
        '',
        'On the server:',
        '2026-12-20T09:01:00Z 500 /api/x db locked',
      ].join('\n'),
    )
    expect(
      section(buildDiagnostics(input({ kind: 'idea', errors }), new Scrubber()), 'errors'),
    ).toMatchObject({ defaultOn: false })
  })

  test('a server page adds the server, and its content list stays off', () => {
    const d = buildDiagnostics(
      input({
        server: {
          loader: 'fabric',
          mcVersion: '26.3',
          loaderVersion: null,
          javaMajor: 25,
          memoryMb: 6144,
          content: [{ modrinth: 'lithium' }, { modrinth: 'voxy', version: '0.2', enabled: false }],
        },
      }),
      new Scrubber(),
    )
    expect(section(d, 'server')).toMatchObject({
      defaultOn: true,
      text: 'Type: Fabric\nMinecraft: 26.3\nLoader version: newest\nJava: 25\nMemory: 6144 MB',
    })
    expect(section(d, 'content')).toMatchObject({
      defaultOn: false,
      text: 'mod lithium newest (Modrinth)\nmod voxy 0.2 (Modrinth) (switched off)',
    })
  })

  test('scrubs every section with one scrubber, so names match across them', () => {
    const d = buildDiagnostics(
      input({
        page: { route: '/servers/survival' },
        logs: { lines: ['flytower-panel[1]: survival crashed, Notch was on from 203.0.113.9'] },
      }),
      new Scrubber({ servers: [{ name: 'survival' }], players: [{ name: 'Notch' }] }),
    )
    expect(section(d, 'page').text).toBe('Page: /servers/server-1')
    expect(section(d, 'logs').text).toBe(
      'flytower-panel[1]: server-1 crashed, <player-1> was on from <ip>',
    )
  })

  test('says why the log is missing', () => {
    const d = buildDiagnostics(input({ logs: { error: 'Update Flytower first.' } }), new Scrubber())
    expect(section(d, 'logs').text).toBe('Update Flytower first.')
  })
})

describe('content lines', () => {
  test('never show a download link, only its file name', () => {
    expect(
      contentLine({
        url: 'https://cdn.example.com/files/My%20Mod-1.0.jar?token=x',
        sha256: 'a'.repeat(64),
        kind: 'mod',
      }),
    ).toBe('mod My Mod-1.0.jar (link)')
    expect(contentLine({ hangar: 'EssentialsX/Essentials' })).toBe(
      'plugin EssentialsX/Essentials newest (Hangar)',
    )
    expect(contentLine({ vanillatweaks: 'Survival/multiplayer sleep' })).toBe(
      'datapack Survival/multiplayer sleep (Vanilla Tweaks)',
    )
  })
})

describe('browsers', () => {
  test('are named from the User-Agent', () => {
    expect(
      browserOf('Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0'),
    ).toBe('Firefox 133 on Linux')
    expect(
      browserOf(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      ),
    ).toBe('Edge 131 on Windows')
    expect(
      browserOf(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('Safari 18.1 on iOS')
    expect(browserOf('curl/8.5.0')).toBe('curl/8.5.0')
  })
})

describe('the error ring', () => {
  test('keeps the newest 20, oldest first, with long messages cut', () => {
    const ring = new ErrorRing()
    for (let i = 1; i <= 25; i++) ring.add({ at: String(i), message: `e${i}` })
    expect(ring.list().map((e) => e.message)).toEqual(
      Array.from({ length: 20 }, (_, i) => `e${i + 6}`),
    )
    ring.add({ at: 'x', message: 'y'.repeat(600) })
    expect(ring.list().at(-1)!.message).toHaveLength(501)
  })

  test('keeps server errors only, not the panel saying no', () => {
    serverErrors().clear()
    recordServerError(Object.assign(new Error('Not yours'), { statusCode: 403 }), '/api/x')
    recordServerError(new TypeError('x is undefined'), '/api/servers/a?b=c')
    expect(serverErrors().list()).toMatchObject([
      { message: 'TypeError: x is undefined', route: '/api/servers/a', status: 500 },
    ])
    serverErrors().clear()
  })

  test('names an error’s cause', () => {
    expect(describeError(new Error('outer', { cause: new Error('inner') }))).toBe(
      'outer (cause: inner)',
    )
  })
})

describe('who can gather diagnostics', () => {
  test('Owner and Admin, and API keys may be given it', () => {
    expect(BUILT_IN_ROLES.owner.permissions).toContain('system.feedback')
    expect(BUILT_IN_ROLES.admin.permissions).toContain('system.feedback')
    expect(BUILT_IN_ROLES.operator.permissions).not.toContain('system.feedback')
    expect(KEY_FORBIDDEN).not.toContain('system.feedback')
    expect(TOOLS.find((t) => t.name === 'gather_diagnostics')).toMatchObject({
      needs: 'system.feedback',
      readOnly: true,
    })
  })
})

describe('GET /api/feedback/diagnostics', () => {
  let api: Harness
  let owner: TestSession
  let restore: () => void
  let journal: () => Promise<unknown>

  beforeAll(async () => {
    api = await createHarness()
    api.server('survival')
    api.db
      .insert(schema.playerNames)
      .values({
        server: 'survival',
        uuid: '069a79f4-44e9-4726-a5be-fca90e38aaf5',
        name: 'Notch',
        updatedAt: new Date(),
      })
      .run()
    owner = api.person('Olive', [['owner', null]])
    journal = async () => ({
      lines: ['flytower-panel[7]: survival: Notch joined from 198.51.100.4, Olive watching'],
    })
    restore = setGlobals({
      agentHello: async () => ({
        kind: 'rust',
        version: '9.9.9',
        protocols: [2],
        subscriptions: [],
      }),
      agent: async (verb: string) => {
        if (verb !== 'journal.tail') throw new Error(`unexpected ${verb}`)
        return journal()
      },
    })
  })
  afterAll(() => restore())

  const get = async (query = '') => {
    const res = await api.fetch('GET', `/api/feedback/diagnostics${query}`, {
      as: owner,
      headers: {
        host: 'panel.mc.example.org',
        'user-agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
      },
    })
    expect(res.status).toBe(200)
    return (await res.json()) as ReturnType<typeof buildDiagnostics>
  }

  test('answers the agreed shape, scrubbed', async () => {
    const errors = JSON.stringify([
      {
        at: '2026-12-20T09:00:00Z',
        message: 'fetch https://panel.mc.example.org/api/x failed',
        status: 502,
      },
    ])
    const d = await get(
      `?kind=bug&page=/servers/survival&server=survival&screen=1920x1080&theme=dark&errors=${encodeURIComponent(errors)}`,
    )
    expect(Object.keys(d).sort()).toEqual(['scrubbedAt', 'sections'])
    expect(d.sections.map((s) => s.id)).toEqual([
      'about',
      'page',
      'errors',
      'server',
      'content',
      'logs',
    ])
    for (const s of d.sections) {
      expect(Object.keys(s).sort()).toEqual(['defaultOn', 'id', 'text', 'title'])
    }
    expect(section(d, 'about').text).toContain('Agent: 9.9.9 (rust)')
    expect(section(d, 'page').text).toBe(
      'Page: /servers/server-1\nBrowser: Firefox 133 on Linux\nScreen: 1920x1080\nTheme: dark',
    )
    expect(section(d, 'errors')).toMatchObject({
      defaultOn: true,
      text: 'In this browser:\n2026-12-20T09:00:00Z 502 fetch https://<panel-domain>/api/x failed',
    })
    expect(section(d, 'server').defaultOn).toBe(true)
    expect(section(d, 'logs').text).toBe(
      'flytower-panel[7]: server-1: <player-1> joined from <ip>, <person-1> watching',
    )
  })

  test('ignores what it can’t read, and a server they can’t see', async () => {
    const d = await get('?server=Not%20A%20Name&screen=huge&errors=%7Bnope')
    expect(section(d, 'server')).toMatchObject({ defaultOn: false })
    expect(section(d, 'errors').text).not.toContain('nope')
  })

  test('says when the agent is too old to read the journal', async () => {
    journal = async () => {
      throw new AgentError('unknown_verb', 'unknown verb journal.tail')
    }
    const d = await get()
    expect(section(d, 'logs').text).toContain('too old to read the journal')
  })
})
