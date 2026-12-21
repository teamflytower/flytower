import { timingSafeEqual } from 'node:crypto'
import { and, asc, count, eq } from 'drizzle-orm'
import { schema, type Db, type DbOrTx } from '../db'
import {
  ALL_PERMISSIONS,
  SERVER_PERMISSIONS,
  can,
  canAnywhere,
  isServerPermission,
  withImplied,
  type Access,
  type Permission,
  type ServerPermission,
} from '../../shared/permissions'
import { KEY_EXPIRY_DAYS, KEY_FORBIDDEN, type KeyExpiry } from '../../shared/api-keys'
import { grantRole, loadAccess } from './access'
import { currentGrants, mayGrant, PeopleError, type GrantInput } from './people'

/** `fty_` + public id + `_` + secret. The prefix lets secret scanners spot a leaked key. */
const TOKEN = /^fty_([a-z0-9]{10})_([A-Za-z0-9_-]{43})$/
const MAX_KEYS_PER_OWNER = 20
/** `last_used_at` is written at most this often per key, so busy scripts don't mean busy disks. */
const TOUCH_MS = 60_000

const sha256 = (s: string) => new Bun.CryptoHasher('sha256').update(s).digest()
const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'

function randomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(10))
  return [...bytes].map((b) => ID_CHARS[b % ID_CHARS.length]).join('')
}

export type ApiKeyRow = typeof schema.apiKeys.$inferSelect

/** Who a request with a key acts as, and what it may do. Kept on `event.context.apiKey`. */
export interface KeyActor {
  keyId: number
  keyName: string
  destructive: boolean
  user: { id: number; name: string }
  access: Access
}

/**
 * Never for API keys, whatever the key's owner can do: signing in, the account and its
 * passkeys, people and access, keys themselves, SSH, the live socket (#127), and the backup
 * encryption key's recovery kit and import (#279).
 */
const NOT_FOR_KEYS = [
  /^\/api\/(auth|account|passkeys|setup|join|people|keys|_auth)(\/|$)/i,
  /^\/api\/ws$/i,
  /^\/api\/system\/ssh$/i,
  /^\/api\/system\/backup-key\/(kit|import)$/i,
  /^\/api\/servers\/[^/]+\/access(\/|$)/i,
]

export const notForKeys = (path: string) => NOT_FOR_KEYS.some((r) => r.test(path))

/**
 * Whether a 401 here should carry `WWW-Authenticate: Bearer`: always on /mcp, whose clients
 * look for it, and whenever a key was sent. Never otherwise, so browsers don't prompt.
 */
export const bearerChallenge = (path: string, sentKey: boolean) => sentKey || path === '/mcp'

/**
 * Marks the API calls the MCP server makes for a tool, so the key's rate limit counts the
 * MCP request once rather than twice. The value is random per process and never leaves it,
 * so a request from outside can't claim to be one.
 */
export const INTERNAL_HEADER = 'x-flytower-internal'
const INTERNAL_SECRET = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')

export function internalCallHeader() {
  return { [INTERNAL_HEADER]: INTERNAL_SECRET }
}

export function isInternalCall(value: string | null | undefined): boolean {
  if (!value || value.length !== INTERNAL_SECRET.length) return false
  return timingSafeEqual(Buffer.from(value), Buffer.from(INTERNAL_SECRET))
}

/** The bearer token in an Authorization header, if it is one of ours. */
export function bearerToken(header: string | null | undefined): string | null {
  const m = header?.match(/^Bearer\s+(\S+)\s*$/i)
  return m?.[1]?.startsWith('fty_') ? m[1] : null
}

/**
 * What a key may do: its owner's access right now, narrowed by the key's scope, without the
 * permissions no key ever gets. Never more than the owner.
 */
export function scopeAccess(
  owner: Access,
  scope: { permissions: readonly Permission[] | null; servers: readonly string[] | null },
): Access {
  const allowed = (p: Permission) =>
    !KEY_FORBIDDEN.includes(p) && (scope.permissions === null || scope.permissions.includes(p))
  if (scope.servers === null) {
    return {
      all: owner.all.filter(allowed),
      servers: Object.fromEntries(
        Object.entries(owner.servers)
          .map(([s, ps]) => [s, ps.filter(allowed)] as const)
          .filter(([, ps]) => ps.length),
      ),
    }
  }
  // Limited to some servers: server permissions held everywhere count only on those.
  const servers: Record<string, ServerPermission[]> = {}
  for (const s of scope.servers) {
    const ps = SERVER_PERMISSIONS.filter(
      (p) => allowed(p) && (owner.all.includes(p) || owner.servers[s]?.includes(p)),
    )
    if (ps.length) servers[s] = ps
  }
  return { all: owner.all.filter((p) => !isServerPermission(p) && allowed(p)), servers }
}

export type KeyCheck = { ok: true; actor: KeyActor } | { ok: false; reason: string }

/** Checks a token and works out what it may do. Touches `last_used_at` now and then. */
export function verifyKey(db: Db, token: string, ip: string, now = Date.now()): KeyCheck {
  const m = token.match(TOKEN)
  if (!m) return { ok: false, reason: "That API key isn't valid." }
  const row = db.select().from(schema.apiKeys).where(eq(schema.apiKeys.publicId, m[1]!)).get()
  const given = sha256(m[2]!)
  // Compare even when there's no row, so timing says nothing about which ids exist.
  const stored = row ? Buffer.from(row.secretHash, 'hex') : Buffer.alloc(given.length)
  if (!timingSafeEqual(stored, given) || !row) {
    return { ok: false, reason: "That API key isn't valid. It may have been revoked." }
  }
  if (row.expiresAt && row.expiresAt.getTime() <= now) {
    return { ok: false, reason: 'That API key has expired.' }
  }
  const user = db
    .select({ id: schema.users.id, name: schema.users.name, version: schema.users.sessionVersion })
    .from(schema.users)
    .where(eq(schema.users.id, row.userId))
    .get()
  const owner = user ? loadAccess(db, user.id, user.version) : null
  if (!user || !owner) return { ok: false, reason: "That API key's owner no longer exists." }
  if (
    !row.lastUsedAt ||
    now - row.lastUsedAt.getTime() >= TOUCH_MS ||
    (row.lastUsedIp ?? 'unknown') !== ip
  ) {
    db.update(schema.apiKeys)
      .set({ lastUsedAt: new Date(now), lastUsedIp: ip === 'unknown' ? null : ip })
      .where(eq(schema.apiKeys.id, row.id))
      .run()
  }
  return {
    ok: true,
    actor: {
      keyId: row.id,
      keyName: row.name,
      destructive: row.destructive,
      user: { id: user.id, name: user.name },
      access: scopeAccess(owner, row),
    },
  }
}

export interface KeyInput {
  name: string
  /** Null: everything the owner can do (less what no key gets). */
  permissions: Permission[] | null
  /** Null: every server the owner can see. */
  servers: string[] | null
  destructive: boolean
  expires: KeyExpiry
}

/**
 * Makes a key for `ownerId`. The token is returned once and never stored. A scope may only
 * name permissions the owner has somewhere and servers they can see.
 */
export function createKey(
  db: Db,
  ownerId: number,
  input: KeyInput,
  createdBy: number,
  now = Date.now(),
) {
  const owner = db.select().from(schema.users).where(eq(schema.users.id, ownerId)).get()
  const access = owner ? loadAccess(db, owner.id, owner.sessionVersion) : null
  if (!owner || !access) throw new PeopleError('No such person.', 404)
  const name = input.name.trim()
  if (!name) throw new PeopleError('Give the key a name.')
  const existing = db.select().from(schema.apiKeys).where(eq(schema.apiKeys.userId, ownerId)).all()
  if (existing.length >= MAX_KEYS_PER_OWNER) {
    throw new PeopleError(`There can be at most ${MAX_KEYS_PER_OWNER} keys each.`)
  }
  if (existing.some((k) => k.name.toLowerCase() === name.toLowerCase())) {
    throw new PeopleError('There is already a key with that name.')
  }

  let permissions: Permission[] | null = null
  if (input.permissions !== null) {
    if (input.permissions.some((p) => KEY_FORBIDDEN.includes(p))) {
      throw new PeopleError("API keys can't manage people, roles or access, or open SSH.")
    }
    permissions = withImplied(input.permissions).filter((p) => !KEY_FORBIDDEN.includes(p))
    const has = (p: Permission) => (isServerPermission(p) ? canAnywhere(access, p) : can(access, p))
    const missing = permissions.find((p) => !has(p))
    if (missing) throw new PeopleError("A key can't have permissions its owner doesn't have.", 403)
    if (!permissions.length) throw new PeopleError('Pick at least one permission.')
  }
  let servers: string[] | null = null
  if (input.servers !== null) {
    servers = [...new Set(input.servers)]
    if (!servers.length) throw new PeopleError('Pick at least one server.')
    for (const s of servers) {
      const exists = db
        .select({ name: schema.servers.name })
        .from(schema.servers)
        .where(eq(schema.servers.name, s))
        .get()
      if (!exists || !can(access, 'server.view', s)) {
        throw new PeopleError(`No such server: ${s}.`)
      }
    }
  }

  const publicId = randomId()
  const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
  const days = KEY_EXPIRY_DAYS[input.expires]
  const row = db
    .insert(schema.apiKeys)
    .values({
      publicId,
      secretHash: sha256(secret).toString('hex'),
      userId: ownerId,
      name,
      permissions,
      servers,
      destructive: input.destructive,
      createdBy,
      expiresAt: days === null ? null : new Date(now + days * 24 * 60 * 60_000),
    })
    .returning()
    .get()
  return { token: `fty_${publicId}_${secret}`, key: keyView(row, new Map()) }
}

export function revokeKey(db: Db, id: number) {
  const row = db.select().from(schema.apiKeys).where(eq(schema.apiKeys.id, id)).get()
  if (!row) throw new PeopleError('No such key.', 404)
  db.delete(schema.apiKeys).where(eq(schema.apiKeys.id, id)).run()
  return row
}

export function keyById(db: DbOrTx, id: number) {
  return db.select().from(schema.apiKeys).where(eq(schema.apiKeys.id, id)).get()
}

/** One owner's keys, oldest first, without their hashes. */
export function listKeys(db: Db, ownerId: number) {
  const rows = db
    .select()
    .from(schema.apiKeys)
    .where(eq(schema.apiKeys.userId, ownerId))
    .orderBy(asc(schema.apiKeys.createdAt))
    .all()
  const names = new Map(
    db
      .select({ id: schema.users.id, name: schema.users.name })
      .from(schema.users)
      .all()
      .map((u) => [u.id, u.name]),
  )
  return rows.map((r) => keyView(r, names))
}

export function keyView(r: ApiKeyRow, names: Map<number, string>) {
  return {
    id: r.id,
    name: r.name,
    prefix: `fty_${r.publicId}`,
    permissions: r.permissions,
    servers: r.servers,
    destructive: r.destructive,
    createdBy: r.createdBy === null ? null : (names.get(r.createdBy) ?? null),
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    lastUsedAt: r.lastUsedAt,
    lastUsedIp: r.lastUsedIp,
  }
}

/** How many keys each owner has, for the service accounts list. */
export function keyCounts(db: DbOrTx): Map<number, number> {
  return new Map(
    db
      .select({ userId: schema.apiKeys.userId, n: count() })
      .from(schema.apiKeys)
      .groupBy(schema.apiKeys.userId)
      .all()
      .map((r) => [r.userId, r.n]),
  )
}

/**
 * Makes a service account with its first role, in one go, so a refused role leaves nothing
 * half made. The same rules as for a person: only access the maker has, and never Owner.
 */
export function createServiceAccount(db: Db, access: Access, rawName: string, grant: GrantInput) {
  const name = rawName.trim()
  if (!name) throw new PeopleError('Give the service account a name.')
  if (grant.roleId === 'owner') throw new PeopleError("A service account can't be an Owner.")
  if (!db.select().from(schema.roles).where(eq(schema.roles.id, grant.roleId)).get()) {
    throw new PeopleError('That role no longer exists.')
  }
  if (
    grant.server !== null &&
    !db.select().from(schema.servers).where(eq(schema.servers.name, grant.server)).get()
  ) {
    throw new PeopleError('That server no longer exists.')
  }
  if (!mayGrant(db, access, grant)) {
    throw new PeopleError("You can't give a service account more access than you have.", 403)
  }
  const clash = db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(and(eq(schema.users.kind, 'service'), eq(schema.users.name, name)))
    .get()
  if (clash) throw new PeopleError('There is already a service account with that name.')
  return db.transaction((tx) => {
    const user = tx.insert(schema.users).values({ name, kind: 'service' }).returning().get()
    grantRole(tx, user.id, grant.roleId, grant.server)
    return user
  })
}

/**
 * Whose keys `self` may see and change: their own; with Manage people, anyone's. Making keys
 * for someone else is only for service accounts, and needs the standing to change what the
 * service account can do, so nobody borrows access they couldn't hand out themselves.
 */
export function checkKeyOwner(
  db: Db,
  self: number,
  access: Access,
  ownerId: number | undefined,
  making: boolean,
): number {
  if (ownerId === undefined || ownerId === self) return self
  if (!can(access, 'people.manage')) {
    throw new PeopleError("You can't manage other people's keys.", 403)
  }
  const owner = db.select().from(schema.users).where(eq(schema.users.id, ownerId)).get()
  if (!owner) throw new PeopleError('No such person.', 404)
  if (making) {
    if (owner.kind !== 'service') {
      throw new PeopleError('People make their own keys, under Your account.', 403)
    }
    if (!currentGrants(db, ownerId).every((g) => mayGrant(db, access, g))) {
      throw new PeopleError(
        "You can't make keys for a service account with more access than you.",
        403,
      )
    }
  }
  return ownerId
}

/** Whether a key may do what a person would confirm with a passkey. */
export function keyElevation(key: { destructive: boolean }) {
  return key.destructive
    ? ({ ok: true } as const)
    : ({
        ok: false,
        reason: "This API key can't do that. Make one with destructive actions allowed.",
      } as const)
}

export type KeyAuth =
  | { ok: true; actor: KeyActor }
  | { ok: false; status: 401 | 403; reason: string }

/** What the auth middleware does with a request carrying a key, before rate limits. */
export function authenticateKey(db: Db, path: string, token: string, ip: string): KeyAuth {
  if (notForKeys(path)) {
    return { ok: false, status: 403, reason: "API keys can't be used for this." }
  }
  const check = verifyKey(db, token, ip)
  return check.ok ? check : { ok: false, status: 401, reason: check.reason }
}

/** For tests: every permission a key could ever hold. */
export const KEYABLE: readonly Permission[] = ALL_PERMISSIONS.filter(
  (p) => !KEY_FORBIDDEN.includes(p),
)

/** What a key for `ownerId` could be given: the owner's keyable permissions and servers. */
export function keyChoices(db: Db, ownerId: number) {
  const owner = db.select().from(schema.users).where(eq(schema.users.id, ownerId)).get()
  const access = owner ? loadAccess(db, owner.id, owner.sessionVersion) : null
  if (!access) return { permissions: [], servers: [] }
  const a = scopeAccess(access, { permissions: null, servers: null })
  const held = new Set<Permission>([...a.all, ...Object.values(a.servers).flat()])
  const servers = db
    .select({ name: schema.servers.name, displayName: schema.servers.displayName })
    .from(schema.servers)
    .orderBy(asc(schema.servers.name))
    .all()
    .filter((s) => can(a, 'server.view', s.name))
  return { permissions: ALL_PERMISSIONS.filter((p) => held.has(p)), servers }
}
