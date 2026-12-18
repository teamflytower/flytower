import { describe, expect, test } from 'bun:test'
import { handle, type Caller } from '../server/mcp/protocol'
import { TOOLS, toolsFor } from '../server/mcp/tools'
import { BUILT_IN_ROLES, type Access } from '../shared/permissions'
import { scopeAccess } from '../server/auth/api-keys'

const ownerKey: Access = scopeAccess(
  { all: [...BUILT_IN_ROLES.owner.permissions], servers: {} },
  { permissions: null, servers: null },
)
const viewer: Access = { all: [], servers: { survival: ['server.view'] } }

function caller(access: Access, destructive = false) {
  const calls: { path: string; init?: { method?: string; body?: unknown } }[] = []
  const c: Caller = {
    access,
    destructive,
    version: '1.6.0',
    api: async (path, init) => {
      calls.push({ path, init })
      if (path.includes('/logs/view')) return { lines: ['a', 'b', 'c'], matched: 3 }
      if (path.endsWith('/forbidden')) {
        throw Object.assign(new Error('x'), {
          statusCode: 403,
          data: { statusMessage: "You don't have permission to do that." },
        })
      }
      return { ok: true }
    },
  }
  return { c, calls }
}

const rpc = (method: string, params?: Record<string, unknown>, id: number | null = 1) => ({
  jsonrpc: '2.0',
  ...(id === null ? {} : { id }),
  method,
  ...(params ? { params } : {}),
})

const names = (access: Access, destructive = false) =>
  toolsFor(access, destructive).map((t) => t.name)

describe('lifecycle', () => {
  test('initialize agrees a version and says it has tools', async () => {
    const { c } = caller(viewer)
    const a = (await handle(rpc('initialize', { protocolVersion: '2025-06-18' }), c)) as {
      result: { protocolVersion: string; capabilities: object; serverInfo: { name: string } }
    }
    expect(a.result.protocolVersion).toBe('2025-06-18')
    expect(a.result.capabilities).toEqual({ tools: { listChanged: false } })
    expect(a.result.serverInfo.name).toBe('flytower')
    const b = (await handle(rpc('initialize', { protocolVersion: '1999-01-01' }), c)) as {
      result: { protocolVersion: string }
    }
    expect(b.result.protocolVersion).toBe('2025-11-25')
  })

  test('notifications and responses get no answer; unknown methods an error', async () => {
    const { c } = caller(viewer)
    expect(await handle(rpc('notifications/initialized', undefined, null), c)).toBeNull()
    expect(await handle({ jsonrpc: '2.0', id: 4, result: {} }, c)).toBeNull()
    expect(await handle(rpc('ping'), c)).toEqual({ jsonrpc: '2.0', id: 1, result: {} })
    expect(await handle(rpc('resources/list'), c)).toMatchObject({ error: { code: -32601 } })
    expect(await handle({ hello: 1 }, c)).toMatchObject({ error: { code: -32600 } })
  })
})

describe('tools', () => {
  test('a key only sees the tools it could use', () => {
    expect(names(viewer)).toEqual([
      'list_servers',
      'get_server',
      'list_players',
      'server_metrics',
      'list_backups',
      'get_job',
      'recent_activity',
    ])
    const full = names(ownerKey)
    expect(full).toContain('send_command')
    expect(full).not.toContain('delete_server')
    expect(names(ownerKey, true)).toEqual(TOOLS.map((t) => t.name))
  })

  test('tools/list describes inputs and marks destructive and read-only tools', async () => {
    const { c } = caller(ownerKey, true)
    const a = (await handle(rpc('tools/list'), c)) as {
      result: {
        tools: {
          name: string
          inputSchema: { type: string; required?: string[] }
          annotations: { destructiveHint: boolean; readOnlyHint: boolean }
        }[]
      }
    }
    const del = a.result.tools.find((t) => t.name === 'delete_server')!
    expect(del.annotations.destructiveHint).toBe(true)
    expect(del.inputSchema.type).toBe('object')
    expect(del.inputSchema.required).toEqual(['server', 'confirm'])
    expect(a.result.tools.find((t) => t.name === 'list_servers')!.annotations.readOnlyHint).toBe(
      true,
    )
  })

  test('a call goes to the matching API route', async () => {
    const { c, calls } = caller(ownerKey)
    const a = (await handle(
      rpc('tools/call', {
        name: 'send_command',
        arguments: { server: 'survival', command: 'say hi' },
      }),
      c,
    )) as { result: { isError: boolean; structuredContent: unknown } }
    expect(a.result.isError).toBe(false)
    expect(a.result.structuredContent).toEqual({ ok: true })
    expect(calls).toEqual([
      {
        path: '/api/servers/survival/command',
        init: { method: 'POST', body: { command: 'say hi' } },
      },
    ])
  })

  test('read_log trims to the lines asked for', async () => {
    const { c, calls } = caller(ownerKey)
    const a = (await handle(
      rpc('tools/call', {
        name: 'read_log',
        arguments: { server: 'survival', lines: 2, contains: 'x' },
      }),
      c,
    )) as { result: { structuredContent: { lines: string[] } } }
    expect(a.result.structuredContent.lines).toEqual(['b', 'c'])
    expect(calls[0]!.path).toBe('/api/servers/survival/logs/view?name=latest.log&q=x')
  })

  test('server names are escaped into the path', async () => {
    const { c, calls } = caller(ownerKey)
    await handle(rpc('tools/call', { name: 'get_server', arguments: { server: '../keys' } }), c)
    expect(calls[0]!.path).toBe('/api/servers/..%2Fkeys')
  })

  test('bad arguments, unknown tools and API refusals come back as tool errors', async () => {
    const { c } = caller(viewer)
    const bad = (await handle(rpc('tools/call', { name: 'get_server', arguments: {} }), c)) as {
      result: { isError: boolean; content: { text: string }[] }
    }
    expect(bad.result.isError).toBe(true)
    expect(bad.result.content[0]!.text).toMatch(/server/)
    const hidden = (await handle(
      rpc('tools/call', { name: 'send_command', arguments: { server: 's', command: 'op me' } }),
      c,
    )) as { result: { isError: boolean; content: { text: string }[] } }
    expect(hidden.result.isError).toBe(true)
    expect(hidden.result.content[0]!.text).toMatch(/No tool called send_command/)
    const refused = (await handle(
      rpc('tools/call', { name: 'get_server', arguments: { server: 'forbidden' } }),
      c,
    )) as { result: { isError: boolean; content: { text: string }[] } }
    expect(refused.result.content[0]!.text).toBe("403: You don't have permission to do that.")
  })

  test("destructive tools need the server's name typed back", async () => {
    const { c, calls } = caller(ownerKey, true)
    const wrong = (await handle(
      rpc('tools/call', {
        name: 'delete_server',
        arguments: { server: 'survival', confirm: 'yes' },
      }),
      c,
    )) as { result: { isError: boolean; content: { text: string }[] } }
    expect(wrong.result.isError).toBe(true)
    expect(calls).toHaveLength(0)
    await handle(
      rpc('tools/call', {
        name: 'reset_world',
        arguments: { server: 'survival', confirm: 'survival', seed: 'keep' },
      }),
      c,
    )
    expect(calls).toEqual([
      { path: '/api/servers/survival/world/reset', init: { method: 'POST', body: { keep: true } } },
    ])
  })
})

describe('where it lives', () => {
  test('/mcp needs a key, and the auth middleware checks it like the API', async () => {
    const route = await Bun.file(new URL('../server/routes/mcp.ts', import.meta.url)).text()
    const body = route.slice(route.indexOf('defineEventHandler('))
    expect(body.split('\n')[1]).toContain('apiKeyOf(event)')
    expect(route).toContain('requireSignedIn(event)')
    const auth = await Bun.file(new URL('../server/middleware/auth.ts', import.meta.url)).text()
    expect(auth).toContain("path !== '/mcp'")
  })
})

describe('auth around /mcp', () => {
  test('a missing or bad key on /mcp is answered with a Bearer challenge', async () => {
    const { bearerChallenge } = await import('../server/auth/api-keys')
    expect(bearerChallenge('/mcp', false)).toBe(true)
    expect(bearerChallenge('/api/servers', true)).toBe(true)
    // A browser without a session isn't asked for a key.
    expect(bearerChallenge('/api/servers', false)).toBe(false)
  })

  test("a tool's own API call is counted once, and outsiders can't claim to be one", async () => {
    const { internalCallHeader, isInternalCall, INTERNAL_HEADER } =
      await import('../server/auth/api-keys')
    const value = internalCallHeader()[INTERNAL_HEADER]!
    expect(isInternalCall(value)).toBe(true)
    expect(isInternalCall(undefined)).toBe(false)
    expect(isInternalCall('')).toBe(false)
    expect(isInternalCall('0'.repeat(value.length))).toBe(false)
    expect(isInternalCall(`${value}0`)).toBe(false)
  })
})
