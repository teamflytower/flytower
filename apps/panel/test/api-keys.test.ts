import { afterEach, describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { openDb, schema } from '../server/db'
import { grantRole, loadAccess } from '../server/auth/access'
import {
  authenticateKey,
  bearerToken,
  checkKeyOwner,
  createKey,
  createServiceAccount,
  KEYABLE,
  keyElevation,
  listKeys,
  notForKeys,
  revokeKey,
  scopeAccess,
  verifyKey,
  type KeyInput,
} from '../server/auth/api-keys'
import { listPeople, PeopleError, removePerson, setGrants } from '../server/auth/people'
import { setApiKeySource } from '../server/db/request-key'
import { can, type Access } from '../shared/permissions'
import { KEY_FORBIDDEN } from '../shared/api-keys'
import { auditActor, describeAudit } from '../shared/utils/audit'

function setup() {
  const db = openDb(':memory:')
  for (const [i, name] of ['survival', 'creative'].entries()) {
    db.insert(schema.servers)
      .values({
        name,
        displayName: name,
        loader: 'vanilla',
        mcVersion: '26.3',
        javaMajor: 25,
        memoryMb: 2048,
        port: 25565 + i,
        rconPort: 25575 + i,
        rconPassword: 'x',
        eulaAcceptedAt: new Date(),
      })
      .run()
  }
  const person = (name: string, role?: string, server: string | null = null) => {
    const id = db.insert(schema.users).values({ name }).returning().get().id
    if (role) grantRole(db, id, role, server)
    return id
  }
  const owner = person('Matt', 'owner')
  return { db, person, owner, access: (id: number) => loadAccess(db, id)! }
}

const everything: KeyInput = {
  name: 'ci',
  permissions: null,
  servers: null,
  destructive: false,
  expires: 'never',
}

const fails = (fn: () => unknown, message: RegExp) => {
  try {
    fn()
  } catch (e) {
    expect(e).toBeInstanceOf(PeopleError)
    expect((e as Error).message).toMatch(message)
    return
  }
  throw new Error('expected a PeopleError')
}

const actorOf = (db: ReturnType<typeof setup>['db'], token: string, now?: number) => {
  const check = verifyKey(db, token, '203.0.113.9', now)
  if (!check.ok) throw new Error(check.reason)
  return check.actor
}

afterEach(() => setApiKeySource(() => null))

describe('tokens', () => {
  test('a new key works once made, and only its exact token does', () => {
    const { db, owner } = setup()
    const { token, key } = createKey(db, owner, everything, owner)
    expect(token).toMatch(/^fty_[a-z0-9]{10}_[A-Za-z0-9_-]{43}$/)
    expect(token.startsWith(key.prefix)).toBe(true)
    expect(actorOf(db, token).user.name).toBe('Matt')
    const wrong = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A')
    expect(verifyKey(db, wrong, 'x').ok).toBe(false)
    expect(verifyKey(db, 'fty_nope', 'x').ok).toBe(false)
  })

  test('only the hash is stored', () => {
    const { db, owner } = setup()
    const { token } = createKey(db, owner, everything, owner)
    const row = db.select().from(schema.apiKeys).get()!
    expect(JSON.stringify(row)).not.toContain(token.slice('fty_'.length + 11))
    expect(row.secretHash).toHaveLength(64)
  })

  test('reads bearer tokens, and leaves other schemes alone', () => {
    expect(bearerToken('Bearer fty_abc')).toBe('fty_abc')
    expect(bearerToken('bearer  fty_abc ')).toBe('fty_abc')
    expect(bearerToken('Basic abc')).toBeNull()
    expect(bearerToken('Bearer something-else')).toBeNull()
    expect(bearerToken(undefined)).toBeNull()
  })

  test('expired and revoked keys stop working', () => {
    const { db, owner } = setup()
    const now = Date.now()
    const { token, key } = createKey(db, owner, { ...everything, expires: '30d' }, owner, now)
    expect(verifyKey(db, token, 'x', now + 29 * 86_400_000).ok).toBe(true)
    const late = verifyKey(db, token, 'x', now + 31 * 86_400_000)
    expect(late.ok).toBe(false)
    expect(!late.ok && late.reason).toMatch(/expired/)
    revokeKey(db, key.id)
    expect(verifyKey(db, token, 'x', now).ok).toBe(false)
  })

  test('remembers when and where it was last used', () => {
    const { db, owner } = setup()
    const { token } = createKey(db, owner, everything, owner)
    verifyKey(db, token, '198.51.100.4')
    const [k] = listKeys(db, owner)
    expect(k!.lastUsedIp).toBe('198.51.100.4')
    expect(k!.lastUsedAt).toBeInstanceOf(Date)
  })
})

describe('never more than the owner', () => {
  test("a full key has the owner's access, less what keys never get", () => {
    const { db, owner, access } = setup()
    const actor = actorOf(db, createKey(db, owner, everything, owner).token)
    for (const p of KEYABLE) expect(can(actor.access, p, 'survival')).toBe(true)
    for (const p of KEY_FORBIDDEN) {
      expect(can(access(owner), p, 'survival')).toBe(true)
      expect(can(actor.access, p, 'survival')).toBe(false)
    }
  })

  test('narrowed to permissions and servers', () => {
    const { db, owner } = setup()
    const { token } = createKey(
      db,
      owner,
      { ...everything, permissions: ['server.power'], servers: ['survival'] },
      owner,
    )
    const a = actorOf(db, token).access
    expect(can(a, 'server.power', 'survival')).toBe(true)
    expect(can(a, 'server.view', 'survival')).toBe(true) // implied
    expect(can(a, 'server.power', 'creative')).toBe(false)
    expect(can(a, 'console.command', 'survival')).toBe(false)
    expect(can(a, 'servers.create')).toBe(false)
  })

  test('follows the owner: a role taken away is gone from the key at once', () => {
    const { db, owner, person, access } = setup()
    const sam = person('Sam', 'operator')
    const { token } = createKey(db, sam, everything, sam)
    expect(can(actorOf(db, token).access, 'console.command', 'survival')).toBe(true)
    setGrants(db, access(owner), sam, [{ roleId: 'viewer', server: null }])
    const a = actorOf(db, token).access
    expect(can(a, 'console.command', 'survival')).toBe(false)
    expect(can(a, 'server.view', 'survival')).toBe(true)
  })

  test("a key's scope can't name what the owner lacks", () => {
    const { db, person } = setup()
    const sam = person('Sam', 'operator', 'survival')
    fails(
      () => createKey(db, sam, { ...everything, permissions: ['files.write'] }, sam),
      /doesn't have/,
    )
    fails(() => createKey(db, sam, { ...everything, servers: ['creative'] }, sam), /No such server/)
    fails(
      () => createKey(db, sam, { ...everything, permissions: ['people.invite'] }, sam),
      /can't manage people/,
    )
    // On one server only, so a server-limited key there is fine.
    const { token } = createKey(db, sam, { ...everything, servers: ['survival'] }, sam)
    expect(can(actorOf(db, token).access, 'server.power', 'survival')).toBe(true)
  })

  test('scopeAccess keeps per-server grants and drops install permissions outside the list', () => {
    const owner: Access = {
      all: ['server.view', 'servers.create'],
      servers: { survival: ['server.view', 'server.power'] },
    }
    expect(scopeAccess(owner, { permissions: null, servers: ['survival', 'creative'] })).toEqual({
      all: ['servers.create'],
      servers: { survival: ['server.view', 'server.power'], creative: ['server.view'] },
    })
    expect(scopeAccess(owner, { permissions: ['server.view'], servers: null })).toEqual({
      all: ['server.view'],
      servers: { survival: ['server.view'] },
    })
  })

  test('a removed owner takes their keys with them', () => {
    const { db, owner, person, access } = setup()
    const sam = person('Sam', 'operator')
    const { token } = createKey(db, sam, everything, sam)
    removePerson(db, access(owner), sam, owner)
    expect(verifyKey(db, token, 'x').ok).toBe(false)
    expect(db.select().from(schema.apiKeys).all()).toHaveLength(0)
  })

  test('signing out everywhere does not stop keys, but they still load fresh access', () => {
    const { db, owner } = setup()
    const { token } = createKey(db, owner, everything, owner)
    db.update(schema.users).set({ sessionVersion: 3 }).where(eq(schema.users.id, owner)).run()
    expect(verifyKey(db, token, 'x').ok).toBe(true)
  })
})

describe('service accounts', () => {
  test('have roles like a person, show separately and never as Owner', () => {
    const { db, owner, access } = setup()
    const op = { roleId: 'operator', server: 'survival' }
    fails(
      () => createServiceAccount(db, access(owner), 'CI bot', { roleId: 'owner', server: null }),
      /Owner/,
    )
    const bot = createServiceAccount(db, access(owner), 'CI bot', op)
    expect(bot.kind).toBe('service')
    fails(() => setGrants(db, access(owner), bot.id, [{ roleId: 'owner', server: null }]), /Owner/)
    const { token } = createKey(db, bot.id, everything, owner)
    const actor = actorOf(db, token)
    expect(actor.user).toEqual({ id: bot.id, name: 'CI bot' })
    expect(can(actor.access, 'server.power', 'survival')).toBe(true)
    expect(can(actor.access, 'server.power', 'creative')).toBe(false)
    const listed = listPeople(db).people.find((p) => p.id === bot.id)!
    expect(listed.kind).toBe('service')
    expect(listed.apiKeys).toBe(1)
    fails(() => createServiceAccount(db, access(owner), 'CI bot', op), /already/)
  })

  test('a refused first role leaves no half-made account', () => {
    const { db, person, access } = setup()
    const sam = person('Sam', 'admin', 'survival')
    fails(
      () => createServiceAccount(db, access(sam), 'Bot', { roleId: 'admin', server: null }),
      /more access/,
    )
    expect(listPeople(db).people.some((p) => p.kind === 'service')).toBe(false)
    expect(
      createServiceAccount(db, access(sam), 'Bot', { roleId: 'admin', server: 'survival' }).name,
    ).toBe('Bot')
  })

  test('names must be unique among keys of one owner', () => {
    const { db, owner } = setup()
    createKey(db, owner, everything, owner)
    fails(() => createKey(db, owner, { ...everything, name: 'CI' }, owner), /already/)
  })
})

describe('whose keys', () => {
  test('your own always; anyone else only with Manage people', () => {
    const { db, owner, person, access } = setup()
    const sam = person('Sam', 'operator')
    expect(checkKeyOwner(db, sam, access(sam), undefined, true)).toBe(sam)
    expect(checkKeyOwner(db, sam, access(sam), sam, true)).toBe(sam)
    fails(() => checkKeyOwner(db, sam, access(sam), owner, false), /other people's keys/)
    // An Owner may see and revoke a person's keys, but not make keys for them.
    expect(checkKeyOwner(db, owner, access(owner), sam, false)).toBe(sam)
    fails(() => checkKeyOwner(db, owner, access(owner), sam, true), /their own keys/)
    fails(() => checkKeyOwner(db, owner, access(owner), 999, false), /No such person/)
  })

  test('no keys for a service account with more access than you', () => {
    const { db, owner, person, access } = setup()
    const manager = person('Pat')
    // Manage people, but only Operator on one server.
    db.insert(schema.roles)
      .values({ id: 'custom-hr', name: 'HR', permissions: ['people.invite', 'people.manage'] })
      .run()
    grantRole(db, manager, 'custom-hr')
    grantRole(db, manager, 'operator', 'survival')
    const strong = createServiceAccount(db, access(owner), 'Strong', {
      roleId: 'admin',
      server: null,
    })
    const weak = createServiceAccount(db, access(owner), 'Weak', {
      roleId: 'operator',
      server: 'survival',
    })
    fails(
      () => checkKeyOwner(db, manager, access(manager), strong.id, true),
      /more access than you/,
    )
    expect(checkKeyOwner(db, manager, access(manager), strong.id, false)).toBe(strong.id)
    expect(checkKeyOwner(db, manager, access(manager), weak.id, true)).toBe(weak.id)
  })
})

describe('the gates a request goes through', () => {
  test('passkey-level actions need a key made with destructive actions', () => {
    expect(keyElevation({ destructive: true }).ok).toBe(true)
    const no = keyElevation({ destructive: false })
    expect(no.ok).toBe(false)
    expect(!no.ok && no.reason).toMatch(/destructive actions allowed/)
  })

  test('a denied path is 403 before the key is even looked at; a bad key is 401', () => {
    const { db, owner } = setup()
    const { token } = createKey(db, owner, everything, owner)
    expect(authenticateKey(db, '/api/account/recovery-codes', token, 'x')).toMatchObject({
      ok: false,
      status: 403,
    })
    expect(authenticateKey(db, '/api/servers', token.replace(/.$/, '_'), 'x')).toMatchObject({
      ok: false,
      status: 401,
    })
    expect(authenticateKey(db, '/api/servers', token, 'x').ok).toBe(true)
    expect(listKeys(db, owner)[0]!.lastUsedIp).toBe('x')
  })

  test('the per-key limit answers 429 with how long to wait', async () => {
    const h3 = await import('h3')
    Object.assign(globalThis, { createError: h3.createError })
    const { limitKey, resetLimits } = await import('../server/utils/limiter')
    resetLimits()
    for (let i = 0; i < 120; i++) limitKey(42)
    try {
      limitKey(42)
      throw new Error('expected a 429')
    } catch (e) {
      const err = e as { statusCode: number; data: { retryAfter: number } }
      expect(err.statusCode).toBe(429)
      expect(err.data.retryAfter).toBeGreaterThan(0)
      expect(err.data.retryAfter).toBeLessThanOrEqual(60)
    }
    // Another key has its own allowance.
    expect(() => limitKey(43)).not.toThrow()
    resetLimits()
  })
})

describe('routes', () => {
  test('keys are kept off sign-in, account, people, keys, SSH and access routes', () => {
    for (const path of [
      '/api/auth/state',
      '/api/account',
      '/api/account/recovery-codes',
      '/api/account/notify/3',
      '/api/passkeys/register',
      '/api/people',
      '/api/people/3/grants',
      '/api/people/service-accounts',
      '/api/keys',
      '/api/keys/4',
      '/api/ws',
      '/api/system/ssh',
      '/api/system/backup-key/kit',
      '/api/system/backup-key/import',
      '/api/servers/survival/access',
      '/api/servers/survival/access/invites/1',
      '/api/PEOPLE',
      '/api/setup/confirm',
      '/api/join',
    ]) {
      expect(notForKeys(path)).toBe(true)
    }
    for (const path of [
      '/api/servers',
      '/api/servers/survival',
      '/api/servers/survival/start',
      '/api/servers/survival/backups',
      '/api/audit',
      '/api/system/updates',
      '/api/system/backup-key',
      '/api/servers/accessible/players',
    ]) {
      expect(notForKeys(path)).toBe(false)
    }
  })

  test('every account and passkey route refuses keys itself, not only through the path list', async () => {
    const glob = new Bun.Glob('server/api/{account,passkeys}/**/*.ts')
    for await (const file of glob.scan(import.meta.dir + '/..')) {
      const body = await Bun.file(`${import.meta.dir}/../${file}`).text()
      if (!/require(SignedIn|Person|User)\(/.test(body)) continue
      expect(`${file}: ${/requirePerson\(/.test(body)}`).toBe(`${file}: true`)
    }
  })
})

describe('audit', () => {
  test('records the key behind an action from the request, and says so', () => {
    const { db, owner } = setup()
    setApiKeySource(() => 'deploy')
    db.insert(schema.audit).values({ userId: owner, action: 'server.start', target: 's' }).run()
    setApiKeySource(() => null)
    db.insert(schema.audit).values({ userId: owner, action: 'server.stop', target: 's' }).run()
    const rows = db.select().from(schema.audit).all()
    expect(rows.map((r) => r.apiKey)).toEqual(['deploy', null])
    expect(auditActor('server.start', 'CI bot', null, 'deploy')).toBe('CI bot (key deploy)')
    expect(auditActor('server.start', 'Matt', null, null)).toBe('Matt')
  })

  test('a failing source never stops the write', () => {
    const { db, owner } = setup()
    setApiKeySource(() => {
      throw new Error('no request here')
    })
    db.insert(schema.audit).values({ userId: owner, action: 'server.start', target: 's' }).run()
    expect(db.select().from(schema.audit).get()!.apiKey).toBeNull()
  })

  test('describes key and service account changes', () => {
    expect(describeAudit('keys.created', null, { name: 'ci', owner: 'CI bot' })).toBe(
      'Made the API key ci for CI bot',
    )
    expect(describeAudit('keys.created', null, { name: 'ci', destructive: true })).toBe(
      'Made the API key ci, with destructive actions allowed',
    )
    expect(describeAudit('keys.revoked', null, { name: 'ci' })).toBe('Revoked the API key ci')
    expect(
      describeAudit('people.service_created', null, {
        person: 'CI bot',
        role: 'operator',
        server: 'survival',
      }),
    ).toBe('Made the service account CI bot (Operator on survival)')
  })
})
