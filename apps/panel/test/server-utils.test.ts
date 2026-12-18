/**
 * Server utils with branches worth pinning down: passkey re-confirmation (session.ts), the file
 * routes' error mapping and permission retry (files-api.ts), and changing who can play
 * (player-actions.ts). Their collaborators are faked through the auto-import globals.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { H3Event } from 'h3'
import { offlineUuid } from '@flytower/providers'
import { RconError } from '@flytower/rcon'
import { openDb, schema, type Db } from '../server/db'
import { FileError } from '../server/files'
import { installAutoImports, setGlobals } from './helpers/harness'

const event = {} as H3Event
let db: Db
let restore: () => void

/** What the fakes saw and will answer, reset per test where it matters. */
const fake = {
  key: undefined as { destructive: boolean; user: { id: number } } | undefined,
  session: {} as { user?: { id: number }; elevatedUntil?: number },
  agentCalls: [] as unknown[][],
  status: 'inactive',
  reply: '' as string | Error,
  commands: [] as string[],
  properties: {} as Record<string, string>,
  lists: {} as Record<string, unknown[]>,
}

let session: typeof import('../server/utils/session')
let files: typeof import('../server/utils/files-api')
let players: typeof import('../server/utils/player-actions')

beforeAll(async () => {
  installAutoImports()
  db = openDb(':memory:')
  db.insert(schema.users).values({ name: 'Matt' }).run()
  restore = setGlobals({
    useDb: () => db,
    apiKeyOf: () => fake.key,
    requireUserSession: async () => fake.session,
    agent: async (...args: unknown[]) => {
      fake.agentCalls.push(args)
      return {}
    },
    findServer: (name: string) => {
      if (name !== 'survival')
        throw Object.assign(new Error('No such server.'), { statusCode: 404 })
      return { name }
    },
    useStatus: () => ({ current: async () => ({ survival: fake.status }) }),
    useConsole: () => ({
      command: async (_: string, cmd: string) => {
        fake.commands.push(cmd)
        if (fake.reply instanceof Error) throw fake.reply
        return fake.reply
      },
    }),
    readProperties: async () => fake.properties,
    updateList: async (_: string, file: string, change: (list: unknown[]) => unknown[]) => {
      fake.lists[file] = change(fake.lists[file] ?? [])
    },
  })
  session = await import('../server/utils/session')
  files = await import('../server/utils/files-api')
  players = await import('../server/utils/player-actions')
})

afterAll(() => restore())

const failure = async (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: { statusCode?: number; statusMessage?: string }) => [e.statusCode, e.statusMessage],
  )

describe('requireElevated', () => {
  test('a person needs to have confirmed with a passkey in the last five minutes', async () => {
    fake.key = undefined
    fake.session = { user: { id: 1 } }
    expect(await failure(session.requireElevated(event))).toEqual([
      403,
      'Confirm with your passkey first.',
    ])
    fake.session = { user: { id: 1 }, elevatedUntil: Date.now() - 1 }
    expect(await failure(session.requireElevated(event))).toEqual([
      403,
      'Confirm with your passkey first.',
    ])
    fake.session = { user: { id: 1 }, elevatedUntil: Date.now() + session.ELEVATION_MS }
    expect(await session.requireElevated(event)).toBe(fake.session as never)
  })

  test('tells the page to ask for the passkey', async () => {
    fake.key = undefined
    fake.session = { user: { id: 1 } }
    const err = await session.requireElevated(event).catch((e: { data?: unknown }) => e)
    expect((err as { data: unknown }).data).toEqual({ elevate: true })
  })

  test('an API key gets through only when made with destructive actions on', async () => {
    fake.key = { destructive: true, user: { id: 1 } }
    expect(await session.requireElevated(event)).toEqual({ user: { id: 1 } } as never)
    fake.key = { destructive: false, user: { id: 1 } }
    const [status, message] = (await failure(session.requireElevated(event)))!
    expect(status).toBe(403)
    expect(message).toMatch(/destructive actions allowed/)
    fake.key = undefined
  })
})

describe('fileAction', () => {
  const ctx = { user: { id: 1 }, name: 'survival' }
  const audited = () =>
    db.select({ action: schema.audit.action, target: schema.audit.target }).from(schema.audit).all()

  test('audits a change, and not a read', async () => {
    db.delete(schema.audit).run()
    expect(await files.fileAction(ctx, 'write', { path: '/a' }, async () => 'ok')).toBe('ok')
    expect(await files.fileAction(ctx, null, {}, async () => 'read')).toBe('read')
    expect(audited()).toEqual([{ action: 'files.write', target: 'survival' }])
  })

  test('a FileError becomes its HTTP status, and nothing is audited', async () => {
    db.delete(schema.audit).run()
    const run = files.fileAction(ctx, 'delete', {}, async () => {
      throw new FileError(409, 'That folder is not empty.')
    })
    expect(await failure(run)).toEqual([409, 'That folder is not empty.'])
    expect(audited()).toEqual([])
  })

  test('on EACCES the agent fixes the permissions and it tries once more', async () => {
    fake.agentCalls = []
    let tries = 0
    const denied = () => Object.assign(new Error('denied'), { code: 'EACCES' })
    const out = await files.fileAction(ctx, null, {}, async () => {
      if (tries++ === 0) throw denied()
      return 'second time'
    })
    expect(out).toBe('second time')
    expect(fake.agentCalls.map((c) => [c[0], c[1]])).toEqual([
      ['server.permissions', { name: 'survival' }],
    ])
    // Denied again: it doesn't loop.
    tries = 0
    const again = files.fileAction(ctx, null, {}, async () => {
      tries++
      throw denied()
    })
    await expect(again).rejects.toThrow('denied')
    expect(tries).toBe(2)
  })

  test('other errors pass through untouched', async () => {
    const boom = new Error('boom')
    await expect(
      files.fileAction(ctx, null, {}, async () => {
        throw boom
      }),
    ).rejects.toBe(boom)
  })
})

describe('changePlayers', () => {
  const reset = (status: string) => {
    fake.status = status
    fake.commands = []
    fake.lists = {}
    fake.reply = ''
    fake.properties = {}
  }

  test('while running, goes through the console', async () => {
    reset('active')
    fake.reply = 'Added Steve to the whitelist'
    expect(await players.changePlayers('survival', 'whitelist-add', 'Steve')).toBe(fake.reply)
    expect(fake.commands).toEqual(['whitelist add Steve'])
    expect(fake.lists).toEqual({})
  })

  test("a refusal from Minecraft is a 400, a console that can't be reached a 502", async () => {
    reset('active')
    fake.reply = 'That player does not exist'
    expect((await failure(players.changePlayers('survival', 'op', 'Nobody')))![0]).toBe(400)
    fake.reply = new RconError('Connection refused')
    expect(await failure(players.changePlayers('survival', 'op', 'Steve'))).toEqual([
      502,
      'Connection refused',
    ])
  })

  test('while stopped, edits the list files', async () => {
    reset('inactive')
    fake.properties = { 'online-mode': 'false' }
    expect(await players.changePlayers('survival', 'ban', 'Steve', 'griefing')).toBe(
      'Saved Steve. It takes effect when the server starts.',
    )
    expect(fake.lists['banned-players.json']).toEqual([
      expect.objectContaining({ uuid: offlineUuid('Steve'), name: 'Steve', reason: 'griefing' }),
    ])
    expect(await players.changePlayers('survival', 'pardon', 'steve')).toMatch(/^Removed steve/)
    expect(fake.lists['banned-players.json']).toEqual([])
    expect(fake.commands).toEqual([])
  })

  test('kicking needs the server running', async () => {
    reset('inactive')
    expect(await failure(players.changePlayers('survival', 'kick', 'Steve'))).toEqual([
      409,
      'Start the server to kick players.',
    ])
  })

  test('an online server looks the name up with Mojang', async () => {
    reset('inactive')
    const real = globalThis.fetch
    const answer = (res: Response) =>
      (globalThis.fetch = (async () => res) as unknown as typeof fetch)
    try {
      answer(Response.json({ id: '069a79f444e94726a5befca90e38aaf5', name: 'Notch' }))
      await players.changePlayers('survival', 'whitelist-add', 'notch')
      expect(fake.lists['whitelist.json']).toEqual([
        { uuid: '069a79f4-44e9-4726-a5be-fca90e38aaf5', name: 'Notch' },
      ])
      answer(new Response(null, { status: 204 }))
      expect(await failure(players.changePlayers('survival', 'op', 'Nobody123'))).toEqual([
        404,
        "There's no Minecraft account called Nobody123.",
      ])
      answer(new Response(null, { status: 503 }))
      expect((await failure(players.changePlayers('survival', 'op', 'Steve')))![0]).toBe(502)
    } finally {
      globalThis.fetch = real
    }
  })

  test("a server that doesn't exist is a 404 before anything else", async () => {
    reset('active')
    expect((await failure(players.changePlayers('nowhere', 'op', 'Steve')))![0]).toBe(404)
    expect(fake.commands).toEqual([])
  })
})
