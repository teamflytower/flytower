import { cpus, release, totalmem } from 'node:os'
import { z } from 'zod'
import { AgentError, ServerName } from '@flytower/protocol'
import { can } from '../../../shared/permissions'
import { schema } from '../../db'
import { buildDiagnostics, type DiagnosticsInput } from '../../feedback/diagnostics'
import { serverErrors, type RecentError } from '../../feedback/errors'
import { Scrubber } from '../../feedback/scrub'
import { getSetting } from '../../settings'
import { updateChannel } from '../../updates'

const BrowserError = z.object({
  at: z.string().max(40),
  message: z.string().max(1000),
  route: z.string().max(300).optional(),
  status: z.number().int().min(0).max(999).optional(),
})

/** What only the browser knows, all optional, so a bare GET (an API key, say) still works. */
const Query = z.object({
  kind: z.enum(['bug', 'idea']).optional().catch(undefined),
  page: z.string().max(300).startsWith('/').optional().catch(undefined),
  server: ServerName.optional().catch(undefined),
  screen: z
    .string()
    .regex(/^\d{2,5}x\d{2,5}$/)
    .optional()
    .catch(undefined),
  theme: z.enum(['light', 'dark']).optional().catch(undefined),
  /** The browser's recent errors, as JSON. Anything that doesn't parse is left out. */
  errors: z.string().max(30_000).optional(),
})

function browserErrors(raw: string | undefined): RecentError[] {
  if (!raw) return []
  try {
    const parsed = z.array(BrowserError).max(20).safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : []
  } catch {
    return []
  }
}

async function osName(): Promise<string | null> {
  try {
    const text = await Bun.file('/etc/os-release').text()
    return /^PRETTY_NAME="?([^"\n]*)"?$/m.exec(text)?.[1] ?? null
  } catch {
    return null
  }
}

async function journal(): Promise<DiagnosticsInput['logs']> {
  try {
    return await agent('journal.tail', { lines: 100 }, { timeoutMs: 10_000 })
  } catch (err) {
    if (err instanceof AgentError && err.code === 'unknown_verb') {
      return { error: 'The agent running is too old to read the journal. Update Flytower first.' }
    }
    return { error: `Couldn't read the journal: ${(err as Error).message}` }
  }
}

/**
 * Diagnostics for a bug report or idea (#409): the sections the report form shows, gathered
 * now and scrubbed on the server. Nothing is stored or sent from here.
 */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.feedback')
  const q = await getValidatedQuery(event, Query.parse)
  const access = eventAccess(event)
  const db = useDb()
  const config = useRuntimeConfig()
  const version = config.version || '0.0.0-dev'

  const servers = db
    .select({
      name: schema.servers.name,
      displayName: schema.servers.displayName,
      hostname: schema.servers.hostname,
      loader: schema.servers.loader,
      mcVersion: schema.servers.mcVersion,
      loaderVersion: schema.servers.loaderVersion,
      javaMajor: schema.servers.javaMajor,
      memoryMb: schema.servers.memoryMb,
      content: schema.servers.content,
    })
    .from(schema.servers)
    .all()
  const players = db
    .selectDistinct({ name: schema.playerNames.name, uuid: schema.playerNames.uuid })
    .from(schema.playerNames)
    .all()
  const people = db
    .select({ name: schema.users.name })
    .from(schema.users)
    .all()
    .map((u) => u.name)
  const server =
    q.server && can(access, 'server.view', q.server)
      ? (servers.find((s) => s.name === q.server) ?? null)
      : null

  const [hello, os, logs] = await Promise.all([agentHello(), osName(), journal()])
  const host = getRequestHost(event, { xForwardedHost: true })
  const scrubber = new Scrubber({
    domains: [host, config.rpId, ...servers.map((s) => s.hostname)].filter((d): d is string => !!d),
    servers,
    people,
    players,
  })

  return buildDiagnostics(
    {
      kind: q.kind,
      about: {
        version,
        channel: updateChannel(getSetting(db, 'update.channel'), version).channel,
        agent: hello ? { kind: hello.kind, version: hello.version } : null,
        os,
        kernel: release(),
        arch: process.arch,
        cpus: cpus().length,
        memoryMb: Math.round(totalmem() / 1024 / 1024),
        bun: Bun.version,
      },
      page: {
        route: q.page,
        userAgent: getRequestHeader(event, 'user-agent'),
        screen: q.screen,
        theme: q.theme,
      },
      errors: { browser: browserErrors(q.errors), server: serverErrors().list() },
      server,
      logs,
    },
    scrubber,
  )
})
