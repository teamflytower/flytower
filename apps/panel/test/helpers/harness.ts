/**
 * A request-level harness for the panel's API: real route handlers behind the real auth
 * middleware, on an in-memory database, without building Nitro. Handlers lean on Nitro's
 * auto-imports, so these are installed as globals first, each read lazily from the module
 * `.nuxt/types/nitro-imports.d.ts` says it comes from (`bun install` writes that file). The
 * session, runtime config and database are fakes the tests control.
 *
 *   const api = await createHarness()
 *   const alice = api.person('Alice', [['viewer', 'survival']])
 *   const res = await api.fetch('GET', '/api/servers/survival', { as: alice })
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, relative, resolve } from 'node:path'
import { openDb, schema, type Db } from '../../server/db'
import { grantRole } from '../../server/auth/access'
import type { Permission } from '../../shared/permissions'

const PANEL = resolve(import.meta.dir, '../..')
const API = join(PANEL, 'server/api')
const IMPORTS = join(PANEL, '.nuxt/types/nitro-imports.d.ts')
const require = createRequire(import.meta.url)

/** A signed-in person's session, as nuxt-auth-utils would hold it in the cookie. */
export interface TestSession {
  user?: { id: number; name: string }
  sessionVersion?: number
  mustEnrolPasskey?: boolean
  inviteId?: number
  elevatedAt?: number
}

/** Auto-imports the harness supplies itself, in place of Nitro's and nuxt-auth-utils'. */
const FAKED = new Set([
  'useDb',
  'useRuntimeConfig',
  'getUserSession',
  'requireUserSession',
  'setUserSession',
  'replaceUserSession',
  'clearUserSession',
])

let installed = false

/**
 * Puts every Nitro auto-import on globalThis, read from its module the first time it's used,
 * so server code can be imported in tests. `useDb` and the session helpers are left for the
 * test to supply (`setGlobals`).
 */
export function installAutoImports() {
  if (installed) return
  if (!existsSync(IMPORTS)) {
    throw new Error(`${IMPORTS} is missing: run \`bun install\` (or nuxt prepare) first.`)
  }
  const line = /^\s*const (\w+): typeof import\('([^']+)'\)(?:\.|\['?)(\w+)/
  for (const text of readFileSync(IMPORTS, 'utf8').split('\n')) {
    const m = line.exec(text)
    if (!m) continue
    const [, name, from, exported] = m as unknown as [string, string, string, string]
    if (FAKED.has(name) || name in globalThis) continue
    // Nitro's own runtime needs a built app; nothing the harness reaches uses it.
    if (from.includes('nitropack/runtime')) continue
    const path = from.startsWith('.') ? resolve(PANEL, '.nuxt/types', from) : from
    Object.defineProperty(globalThis, name, {
      configurable: true,
      get() {
        const value = (require(path) as Record<string, unknown>)[exported]
        Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
        return value
      },
    })
  }
  installed = true
}

/**
 * Replaces auto-imports (or anything else on globalThis) with fakes, for code that calls them
 * without importing. Returns a function that puts the old values back.
 */
export function setGlobals(values: Record<string, unknown>): () => void {
  const g = globalThis as Record<string, unknown>
  const before = Object.keys(values).map((k) => [k, Object.getOwnPropertyDescriptor(g, k)] as const)
  for (const [k, v] of Object.entries(values)) {
    Object.defineProperty(g, k, { configurable: true, writable: true, value: v })
  }
  return () => {
    for (const [k, d] of before) {
      if (d) Object.defineProperty(g, k, d)
      else delete g[k]
    }
  }
}

/**
 * A copy of a module of its own, apart from the one other test files share, for modules that
 * keep state (singletons bound to the database the first caller had).
 *
 *   const stats = await freshImport<typeof import('../server/utils/stats')>(
 *     new URL('../server/utils/stats.ts', import.meta.url), 'my-test')
 */
export async function freshImport<T>(url: URL, tag: string): Promise<T> {
  return (await import(`${url.href}?${tag}`)) as T
}

/** One API route file, as Nitro would mount it. */
export interface Route {
  file: string
  method: string
  /** The route's path, with `:param` for each `[param]`. */
  path: string
}

/** Every route file under server/api, with its method and path. */
export function apiRoutes(dir = API): Route[] {
  return readdirSync(dir).flatMap((f): Route[] => {
    const p = join(dir, f)
    if (statSync(p).isDirectory()) return apiRoutes(p)
    if (!p.endsWith('.ts')) return []
    const file = relative(API, p)
    const m = /^(.*?)(?:\.(get|post|put|patch|delete|head))?\.ts$/.exec(file)!
    const parts = m[1]!.split('/').filter((s) => s !== 'index')
    const path =
      '/api/' +
      parts
        .map((s) => s.replace(/^\[\.\.\.(\w+)\]$/, '**:$1').replace(/^\[(\w+)\]$/, ':$1'))
        .join('/')
    return [{ file, method: (m[2] ?? 'all').toUpperCase(), path: path.replace(/\/$/, '') }]
  })
}

export interface Harness {
  db: Db
  /** Adds a person with roles (role id, server or null for all) and returns their session. */
  person(name: string, grants?: [role: string, server: string | null][]): TestSession
  /** Adds a custom role holding exactly `permissions` (stored as given, nothing implied). */
  role(id: string, permissions: string[]): void
  /** Adds a server row, enough for routes that look one up. */
  server(name: string): void
  fetch(
    method: string,
    path: string,
    opts?: { as?: TestSession; body?: unknown; headers?: Record<string, string> },
  ): Promise<Response>
}

/**
 * A fresh install with setup finished (one passkey exists), its own database, and every
 * route under server/api mounted behind the auth middleware.
 */
export async function createHarness({ setupDone = true } = {}): Promise<Harness> {
  installAutoImports()
  const h3 = await import('h3')
  const db = openDb(':memory:')
  const sessions = new Map<string, TestSession>()
  const SESSION_HEADER = 'x-test-session'
  const sessionOf = (event: import('h3').H3Event): TestSession => {
    const id = h3.getRequestHeader(event, SESSION_HEADER)
    return (id && sessions.get(id)) || {}
  }
  // Globals are shared, so each harness puts its own fakes back before every request.
  const activate = () => {
    const g = globalThis as Record<string, unknown>
    g.useDb = () => db
    g.useRuntimeConfig = () => ({ dbPath: ':memory:', public: {} })
    g.getUserSession = async (event: import('h3').H3Event) => sessionOf(event)
    g.requireUserSession = async (event: import('h3').H3Event) => {
      const s = sessionOf(event)
      if (!s.user) throw h3.createError({ statusCode: 401, statusMessage: 'Unauthorized' })
      return s
    }
    g.clearUserSession = async (event: import('h3').H3Event) => {
      const id = h3.getRequestHeader(event, SESSION_HEADER)
      if (id) sessions.delete(id)
      return true
    }
    g.setUserSession = g.replaceUserSession = async (
      event: import('h3').H3Event,
      data: TestSession,
    ) => {
      const id = h3.getRequestHeader(event, SESSION_HEADER) ?? crypto.randomUUID()
      const next = { ...sessions.get(id), ...data }
      sessions.set(id, next)
      return next
    }
  }
  activate()

  // Setup is finished once a passkey exists.
  if (setupDone) {
    const first = db.insert(schema.users).values({ name: 'Owner' }).returning().get()
    db.insert(schema.credentials)
      .values({ id: 'cred', userId: first.id, publicKey: Buffer.from([1]), nickname: 'Key' })
      .run()
  }

  const app = h3.createApp()
  const auth = require(join(PANEL, 'server/middleware/auth.ts')).default
  app.use(auth)
  const router = h3.createRouter()
  for (const r of apiRoutes()) {
    const handler = require(join(API, r.file)).default as import('h3').EventHandler
    const method = r.method.toLowerCase() as 'get'
    router[method === ('all' as string) ? 'use' : method](r.path, handler)
  }
  app.use(router)
  const handle = h3.toWebHandler(app)

  return {
    db,
    person(name, grants = []) {
      const user = db.insert(schema.users).values({ name }).returning().get()
      for (const [role, server] of grants) grantRole(db, user.id, role, server)
      const session: TestSession = { user: { id: user.id, name }, sessionVersion: 0 }
      return session
    },
    role(id, permissions) {
      db.insert(schema.roles)
        .values({ id, name: id, permissions: permissions as Permission[] })
        .onConflictDoNothing()
        .run()
    },
    server(name) {
      const n = db.select({ name: schema.servers.name }).from(schema.servers).all().length
      db.insert(schema.servers)
        .values({
          name,
          displayName: name,
          loader: 'vanilla',
          mcVersion: '1.21.4',
          javaMajor: 21,
          memoryMb: 1024,
          port: 25565 + n,
          rconPort: 25575 + n,
          rconPassword: 'x',
          eulaAcceptedAt: new Date(),
        } as typeof schema.servers.$inferInsert)
        .run()
    },
    async fetch(method, path, opts = {}) {
      activate()
      const headers: Record<string, string> = { ...opts.headers }
      if (opts.as) {
        const id = crypto.randomUUID()
        sessions.set(id, opts.as)
        headers[SESSION_HEADER] = id
      }
      if (opts.body !== undefined) headers['content-type'] = 'application/json'
      return handle(
        new Request(`http://panel.test${path}`, {
          method,
          headers,
          body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        }),
      )
    },
  }
}
