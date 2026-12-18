/**
 * The API as a client meets it: real requests through the auth middleware to the real route
 * handlers (see helpers/harness.ts). permissions.test.ts checks each route's source names the
 * right permission; these check that the check really happens, and that people only see the
 * servers they hold a role on.
 */
import { beforeAll, describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { schema } from '../server/db'
import { createKey } from '../server/auth/api-keys'
import { ALL_PERMISSIONS, isServerPermission } from '../shared/permissions'
import { apiRoutes, createHarness, type Harness, type TestSession } from './helpers/harness'
import { ROUTE_PERMISSIONS } from './helpers/route-permissions'

let api: Harness
let owner: TestSession
let viewer: TestSession
let nobody: TestSession

beforeAll(async () => {
  api = await createHarness()
  api.server('survival')
  api.server('creative')
  owner = api.person('Olive', [['owner', null]])
  viewer = api.person('Vic', [['viewer', 'survival']])
  nobody = api.person('Nell')
})

const body = async (res: Response) => (await res.json()) as Record<string, unknown>

describe('the auth middleware', () => {
  test('open routes answer anyone', async () => {
    expect((await api.fetch('GET', '/api/health')).status).toBe(200)
    expect((await api.fetch('GET', '/api/auth/state')).status).toBe(200)
  })

  test('everything else needs a session', async () => {
    for (const [method, path] of [
      ['GET', '/api/servers'],
      ['GET', '/api/servers/survival'],
      ['GET', '/api/audit'],
      ['GET', '/api/people'],
      ['POST', '/api/servers/survival/start'],
      ['GET', '/mcp'],
    ] as const) {
      const res = await api.fetch(method, path)
      expect(`${method} ${path} ${res.status}`).toBe(`${method} ${path} 401`)
    }
  })

  test('before setup only the setup routes answer', async () => {
    const fresh = await createHarness({ setupDone: false })
    const res = await fresh.fetch('GET', '/api/servers')
    expect(res.status).toBe(403)
    expect((await body(res)).statusMessage).toBe('Finish setup first.')
    // Open routes still answer, and the setup routes get as far as checking their input.
    expect((await fresh.fetch('GET', '/api/health')).status).toBe(200)
    const setup = await fresh.fetch('POST', '/api/setup/token', { body: {} })
    expect(setup.status).not.toBe(401)
    expect(setup.status).not.toBe(403)
  })

  test('someone removed since signing in is signed out', async () => {
    const gone = api.person('Gus', [['owner', null]])
    expect((await api.fetch('GET', '/api/servers/survival', { as: gone })).status).toBe(200)
    api.db.delete(schema.users).where(eq(schema.users.id, gone.user!.id)).run()
    expect((await api.fetch('GET', '/api/servers/survival', { as: gone })).status).toBe(401)
  })

  test('signing out everywhere ends older sessions', async () => {
    const pat = api.person('Pat', [['owner', null]])
    api.db
      .update(schema.users)
      .set({ sessionVersion: 1 })
      .where(eq(schema.users.id, pat.user!.id))
      .run()
    expect((await api.fetch('GET', '/api/servers/survival', { as: pat })).status).toBe(401)
    const fresh = { ...pat, sessionVersion: 1 }
    expect((await api.fetch('GET', '/api/servers/survival', { as: fresh })).status).toBe(200)
  })

  test('after a recovery-code sign-in only passkey enrolment answers', async () => {
    const rec = { ...owner, mustEnrolPasskey: true }
    const res = await api.fetch('GET', '/api/servers/survival', { as: rec })
    expect(res.status).toBe(403)
    expect((await body(res)).statusMessage).toBe('Add a new passkey first.')
    const enrol = await api.fetch('POST', '/api/passkeys/register-options', { as: rec, body: {} })
    expect([401, 403]).not.toContain(enrol.status)
  })

  test('changes from another site are refused, reads are not', async () => {
    const headers = { origin: 'https://evil.example', host: 'panel.test' }
    const post = await api.fetch('POST', '/api/servers/survival/start', { as: owner, headers })
    expect(post.status).toBe(403)
    expect((await body(post)).statusMessage).toBe('That request came from another site.')
    const get = await api.fetch('GET', '/api/servers/survival', { as: owner, headers })
    expect(get.status).toBe(200)
  })
})

describe('API keys', () => {
  test("a key acts with its own access, and can't reach account routes", async () => {
    const { token } = createKey(
      api.db,
      owner.user!.id,
      {
        name: 'ci',
        permissions: ['server.view'],
        servers: ['survival'],
        destructive: false,
        expires: '30d',
      },
      owner.user!.id,
    )
    const auth = { authorization: `Bearer ${token}` }
    expect((await api.fetch('GET', '/api/servers/survival', { headers: auth })).status).toBe(200)
    // Narrower than its owner: the key only sees survival.
    expect((await api.fetch('GET', '/api/servers/creative', { headers: auth })).status).toBe(404)
    expect((await api.fetch('GET', '/api/account', { headers: auth })).status).toBe(403)
    const wrong = { authorization: `Bearer ${token.slice(0, -1)}x` }
    const res = await api.fetch('GET', '/api/servers/survival', { headers: wrong })
    expect(res.status).toBe(401)
  })

  test('MCP clients are told a key is what they need', async () => {
    const res = await api.fetch('POST', '/mcp', { body: {} })
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toBe('Bearer realm="flytower"')
  })
})

describe('server scoping', () => {
  test("a server you can't see answers exactly like one that doesn't exist", async () => {
    const hidden = await api.fetch('GET', '/api/servers/creative', { as: viewer })
    const missing = await api.fetch('GET', '/api/servers/nowhere', { as: viewer })
    expect(hidden.status).toBe(404)
    expect(missing.status).toBe(404)
    expect(await hidden.text()).toBe(await missing.text())
  })

  test('a role on one server reaches that server only', async () => {
    expect((await api.fetch('GET', '/api/servers/survival', { as: viewer })).status).toBe(200)
    expect((await api.fetch('GET', '/api/servers/survival', { as: nobody })).status).toBe(404)
    expect((await api.fetch('GET', '/api/servers/creative', { as: owner })).status).toBe(200)
  })

  test("seeing a server isn't running it", async () => {
    const res = await api.fetch('POST', '/api/servers/survival/start', { as: viewer })
    expect(res.status).toBe(403)
    // On a server they can't see, the same request doesn't reveal it exists.
    const other = await api.fetch('POST', '/api/servers/creative/start', { as: viewer })
    expect(other.status).toBe(404)
  })

  test('the server list holds only the servers you can see', async () => {
    const names = async (as: TestSession) => {
      const res = await api.fetch('GET', '/api/servers', { as })
      expect(res.status).toBe(200)
      return ((await res.json()) as { name: string }[]).map((s) => s.name).sort()
    }
    expect(await names(owner)).toEqual(['creative', 'survival'])
    expect(await names(viewer)).toEqual(['survival'])
    expect(await names(nobody)).toEqual([])
  })

  test('activity is filtered to the servers you can see', async () => {
    api.db
      .insert(schema.audit)
      .values([
        { userId: owner.user!.id, action: 'server.start', target: 'survival' },
        { userId: owner.user!.id, action: 'server.start', target: 'creative' },
      ] as (typeof schema.audit.$inferInsert)[])
      .run()
    const targets = async (as: TestSession) => {
      const res = await api.fetch('GET', '/api/audit', { as })
      expect(res.status).toBe(200)
      const { items } = (await res.json()) as { items: { target: string | null }[] }
      return items.map((i) => i.target).sort()
    }
    expect(await targets(viewer)).toEqual(['survival'])
    expect(await targets(owner)).toEqual(['creative', 'survival'])
  })

  test('install-wide routes need an install-wide grant', async () => {
    expect((await api.fetch('GET', '/api/people', { as: viewer })).status).toBe(403)
    expect((await api.fetch('GET', '/api/people', { as: owner })).status).toBe(200)
  })
})

/** A concrete URL for a route, on server `survival`, with 1 for any other parameter. */
const urlFor = (path: string) =>
  path
    .replace(':name', 'survival')
    .replace(/\*\*:\w+/, 'x')
    .replace(/:\w+/g, '1')

describe('every route checks the permission it declares', () => {
  const routes = apiRoutes()
    .filter((r) => !['open', 'signed-in'].includes(ROUTE_PERMISSIONS[r.file] ?? 'open'))
    .map((r) => ({ ...r, permission: ROUTE_PERMISSIONS[r.file]! }))

  test('there are routes to check', () => {
    expect(routes.length).toBeGreaterThan(100)
  })

  test.each(routes.map((r) => [`${r.method} ${r.path}`, r] as const))(
    '%s: signed out 401, without the permission 403',
    async (_, r) => {
      const method = r.method === 'ALL' ? 'GET' : r.method
      const url = urlFor(r.path)
      expect((await api.fetch(method, url)).status).toBe(401)

      // Everything but the one permission, on every server. Seeing a server comes with any
      // permission on it, so a route that needs only that gets someone with install ones.
      const role = `all-but-${r.permission}`
      const rest = ALL_PERMISSIONS.filter((p) =>
        r.permission === 'server.view' ? !isServerPermission(p) : p !== r.permission,
      )
      api.role(role, rest)
      const almost = api.person(role, [[role, null]])
      const res = await api.fetch(method, url, { as: almost })
      const expected = r.permission === 'server.view' ? 404 : 403
      expect(`${res.status} ${(await body(res)).statusMessage}`).toBe(
        `${expected} ${expected === 404 ? 'No such server.' : "You don't have permission to do that."}`,
      )
    },
  )
})
