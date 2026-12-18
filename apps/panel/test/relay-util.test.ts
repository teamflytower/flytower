/**
 * server/utils/relay.ts: saving a server's Discord chat relay (the webhook URL sealed, a
 * failure remembered and cleared), the signed addresses of player heads, and which servers
 * take chat from a Discord channel. The relay itself is tested in discord-relay.test.ts.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { openDb, schema, type Db } from '../server/db'
import type { StoredRelay } from '../shared/discord-relay'
import { INBOUND_OFF } from '../shared/discord-relay'
import { freshImport, installAutoImports, setGlobals } from './helpers/harness'

// deriveSecret needs Nitro's runtime config; a fixed key per label is enough here.
mock.module('nuxt/server', () => ({
  deriveSecret: async (label: string) =>
    new Bun.CryptoHasher('sha256').update(`test:${label}`).digest('hex'),
}))

const HOOK = 'https://discord.com/api/webhooks/123456789012345678/secret-token-abc'
const OTHER = 'https://discord.com/api/webhooks/987654321098765432/other-token-xyz'
const INPUT = { chat: true, joins: true, deaths: true, advancements: false, fromDiscord: false }

let db: Db
let restore: () => void
let relay: typeof import('../server/utils/relay')

beforeAll(async () => {
  installAutoImports()
  db = openDb(':memory:')
  restore = setGlobals({
    useDb: () => db,
    useRuntimeConfig: () => ({ rpId: 'panel.example' }),
    useLogWatcher: () => ({ listenLines: () => {} }),
    discordInbound: () => INBOUND_OFF,
  })
  relay = await freshImport<typeof import('../server/utils/relay')>(
    new URL('../server/utils/relay.ts', import.meta.url),
    'relay-util',
  )
  for (const [i, name] of ['survival', 'creative'].entries()) {
    db.insert(schema.servers)
      .values({
        name,
        displayName: name,
        loader: 'vanilla',
        mcVersion: '1.21.4',
        javaMajor: 21,
        memoryMb: 1024,
        port: 25565 + i,
        rconPort: 25575 + i,
        rconPassword: 'x',
        eulaAcceptedAt: new Date(),
      } as typeof schema.servers.$inferInsert)
      .run()
  }
})

afterAll(() => restore())

afterEach(() => {
  for (const name of ['survival', 'creative']) relay.removeRelay(name)
})

const stored = (server: string): StoredRelay | null =>
  db
    .select({ r: schema.servers.discordRelay })
    .from(schema.servers)
    .where(eq(schema.servers.name, server))
    .get()?.r ?? null

const status = async (p: Promise<unknown>) =>
  p.then(
    () => 200,
    (e: { statusCode?: number }) => e.statusCode,
  )

describe('saveRelay', () => {
  test('seals the webhook URL and keeps only a masked copy in the clear', async () => {
    const view = await relay.saveRelay('survival', { ...INPUT, url: HOOK })
    const row = stored('survival')!
    expect(JSON.stringify(row)).not.toContain('secret-token-abc')
    expect(row.target).not.toContain('secret-token-abc')
    expect(view).toMatchObject({ configured: true, target: row.target, chat: true, broken: false })
    expect(JSON.stringify(view)).not.toContain('secret-token-abc')
    // The sealed URL opens again for a test message.
    expect(await relay.relayTestUrl('survival')).toBe(HOOK)
  })

  test('needs a URL the first time, and refuses one that is not a webhook', async () => {
    expect(await status(relay.saveRelay('survival', INPUT))).toBe(400)
    expect(await status(relay.saveRelay('survival', { ...INPUT, url: 'ftp://x' }))).toBe(400)
    expect(stored('survival')).toBeNull()
  })

  test('leaving the URL out keeps the stored one and clears a past failure', async () => {
    await relay.saveRelay('survival', { ...INPUT, url: HOOK })
    db.update(schema.servers)
      .set({
        discordRelay: { ...stored('survival')!, lastError: 'Gone', lastErrorAt: 1, broken: true },
      })
      .where(eq(schema.servers.name, 'survival'))
      .run()
    await relay.saveRelay('survival', { ...INPUT, joins: false })
    const row = stored('survival')!
    expect(row).toMatchObject({ joins: false, lastError: null, lastErrorAt: null, broken: false })
    expect(await relay.relayTestUrl('survival')).toBe(HOOK)
    expect(await relay.relayTestUrl('survival', OTHER)).toBe(OTHER)
  })

  test("chat from Discord asks Discord for the webhook's channel, once", async () => {
    const fetch = spyOn(globalThis, 'fetch').mockImplementation((async () =>
      Response.json({
        channel_id: '555555555',
        guild_id: '777777777',
      })) as unknown as typeof globalThis.fetch)
    await relay.saveRelay('survival', { ...INPUT, url: HOOK, fromDiscord: true })
    expect(stored('survival')).toMatchObject({
      fromDiscord: true,
      channelId: '555555555',
      guildId: '777777777',
    })
    expect(relay.serversFromChannel('555555555')).toEqual(['survival'])
    // Saved again with the same webhook, the channel is already known.
    await relay.saveRelay('survival', { ...INPUT, fromDiscord: true })
    expect(fetch).toHaveBeenCalledTimes(1)
    // A new webhook may be in another channel.
    await relay.saveRelay('survival', { ...INPUT, url: OTHER, fromDiscord: true })
    expect(fetch).toHaveBeenCalledTimes(2)
    fetch.mockRestore()
  })

  test("a webhook Discord doesn't know is refused with Discord's reason", async () => {
    const fetch = spyOn(globalThis, 'fetch').mockImplementation(
      (async () => new Response('', { status: 404 })) as unknown as typeof globalThis.fetch,
    )
    const err = await relay
      .saveRelay('survival', { ...INPUT, url: HOOK, fromDiscord: true })
      .catch((e: { statusCode: number; statusMessage: string }) => e)
    expect(err).toMatchObject({ statusCode: 400 })
    expect((err as { statusMessage: string }).statusMessage).toContain('doesn’t exist any more')
    expect(stored('survival')).toBeNull()
    fetch.mockRestore()
  })
})

describe('serversFromChannel', () => {
  test('only servers with chat from Discord on, for that channel', async () => {
    const fetch = spyOn(globalThis, 'fetch').mockImplementation((async () =>
      Response.json({
        channel_id: '555555555',
        guild_id: null,
      })) as unknown as typeof globalThis.fetch)
    await relay.saveRelay('survival', { ...INPUT, url: HOOK, fromDiscord: true })
    await relay.saveRelay('creative', { ...INPUT, url: HOOK, fromDiscord: false })
    expect(relay.serversFromChannel('555555555')).toEqual(['survival'])
    expect(relay.serversFromChannel('556555555')).toEqual([])
    relay.removeRelay('survival')
    expect(relay.serversFromChannel('555555555')).toEqual([])
    fetch.mockRestore()
  })
})

describe('relayTestUrl', () => {
  test('without a URL or a stored relay there is nothing to test', async () => {
    expect(await status(relay.relayTestUrl('creative'))).toBe(400)
  })
})

describe('headSignature', () => {
  const uuid = '069a79f4-44e9-4726-a5be-fca90e38aaf5'

  test('is short, stable, and the same with or without dashes', async () => {
    const sig = await relay.headSignature(uuid)
    expect(sig).toMatch(/^[0-9a-f]{24}$/)
    expect(await relay.headSignature(uuid)).toBe(sig)
    expect(await relay.headSignature(uuid.replaceAll('-', ''))).toBe(sig)
  })

  test('differs from player to player', async () => {
    const other = '853c80ef-3c37-49fd-aa49-938b674adae6'
    expect(await relay.headSignature(other)).not.toBe(await relay.headSignature(uuid))
  })
})

describe('relayHttpError', () => {
  test('turns a bad address into a 400 and lets anything else through', async () => {
    const { NotifyError } = await import('../server/notify')
    expect(() => relay.relayHttpError(new NotifyError('Bad address.'))).toThrow(
      expect.objectContaining({ statusCode: 400, statusMessage: 'Bad address.' }),
    )
    const other = new Error('boom')
    expect(() => relay.relayHttpError(other)).toThrow(other)
  })
})
