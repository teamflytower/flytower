import { describe, expect, it } from 'bun:test'
import { eq } from 'drizzle-orm'
import { openDb, schema } from '../server/db'
import { sealer } from '../server/backups/offsite'
import { NotifyError, NotifyService, PersonalInput } from '../server/notify'
import { isLocalAddress } from '../server/local-address'
import { canHear } from '../shared/notify'
import type { Access } from '../shared/permissions'

const DISCORD = 'https://discord.com/api/webhooks/123456789/abcDEF_secret-token'
const NTFY = 'https://ntfy.example.com/flytower-7f3k2q9x'

function setup() {
  const db = openDb(':memory:')
  const alice = db.insert(schema.users).values({ name: 'Alice' }).returning().get().id
  const bob = db.insert(schema.users).values({ name: 'Bob' }).returning().get().id
  const access = new Map<number, Access | null>([
    [alice, { all: [], servers: { survival: ['server.view'] } }],
    [bob, { all: ['server.view', 'system.updates'], servers: {} }],
  ])
  const calls: { url: string; body: unknown }[] = []
  const hosts: Record<string, string[]> = {
    'ntfy.example.com': ['203.0.113.7'],
    'sneaky.example.com': ['10.0.0.5'],
  }
  const seal = sealer(async () => 'ab'.repeat(32))
  const svc = new NotifyService({
    db,
    seal: seal.seal,
    unseal: seal.unseal,
    origin: () => 'https://panel.example.com',
    displayName: () => null,
    retryMs: [],
    sleep: async () => {},
    accessOf: (id) => access.get(id) ?? null,
    resolve: async (host) => {
      const found = hosts[host]
      if (!found) throw new Error('ENOTFOUND')
      return found
    },
    fetch: async (url, init = {}) => {
      calls.push({ url, body: JSON.parse(String(init.body)) })
      return new Response(null, { status: 204 })
    },
  })
  return { db, svc, calls, alice, bob, access, hosts }
}

const input = (over: Partial<PersonalInput> = {}): PersonalInput => ({
  name: 'My phone',
  kind: 'discord',
  url: DISCORD,
  events: ['server.crashed', 'disk.full', 'update.flytower', 'player.joined'],
  servers: [],
  enabled: true,
  ...over,
})

const crashed = (server: string) => ({
  kind: 'server.crashed' as const,
  server,
  title: `${server} crashed`,
  severity: 'critical' as const,
})

describe('who can hear what', () => {
  const viewer: Access = { all: [], servers: { survival: ['server.view'] } }
  const admin: Access = { all: ['server.view', 'system.updates'], servers: {} }
  const nobody: Access = { all: [], servers: {} }

  it('needs server.view for server events', () => {
    expect(canHear(viewer, 'server.crashed', 'survival')).toBe(true)
    expect(canHear(viewer, 'server.crashed', 'creative')).toBe(false)
    expect(canHear(viewer, 'server.crashed')).toBe(true)
    expect(canHear(nobody, 'server.crashed')).toBe(false)
    expect(canHear(admin, 'player.joined', 'anything')).toBe(true)
  })

  it('offers Flytower updates only to people who can update it, and the disk to all', () => {
    expect(canHear(viewer, 'update.flytower')).toBe(false)
    expect(canHear(admin, 'update.flytower')).toBe(true)
    expect(canHear(nobody, 'disk.full')).toBe(true)
  })
})

describe('a person’s own channels', () => {
  it('keeps only the events and servers the person may hear about', async () => {
    const { svc, alice } = setup()
    const c = await svc.addPersonal(alice, input({ servers: ['survival', 'creative'] }))
    expect(c.events).toEqual(['server.crashed', 'disk.full', 'player.joined'])
    expect(c.servers).toEqual(['survival'])
    expect(c.target).toBe('discord.com/api/webhooks/123456789/••••')
  })

  it('refuses JSON webhooks, private addresses and plain http', async () => {
    const { svc, alice } = setup()
    expect(() => PersonalInput.parse({ ...input(), kind: 'webhook' })).toThrow()
    for (const url of [
      'https://sneaky.example.com/topic',
      'https://127.0.0.1/topic',
      'https://[::1]/topic',
      'https://[::ffff:127.0.0.1]/topic',
      'https://[::ffff:a00:1]/topic',
      'https://localhost/topic',
      'http://ntfy.example.com/topic',
      'https://nowhere.example.com/topic',
    ]) {
      await expect(svc.addPersonal(alice, input({ kind: 'ntfy', url }))).rejects.toThrow(
        NotifyError,
      )
    }
    await expect(svc.addPersonal(alice, input({ kind: 'ntfy', url: NTFY }))).resolves.toBeTruthy()
  })

  it('sends only events about servers the owner can see, checked at send time', async () => {
    const { svc, calls, alice, access } = setup()
    await svc.addPersonal(alice, input())
    svc.notify(crashed('survival'))
    svc.notify(crashed('creative'))
    await svc.idle()
    expect(calls).toHaveLength(1)
    expect((calls[0]!.body as { embeds: { title: string }[] }).embeds[0]!.title).toBe(
      'survival crashed',
    )

    // Losing the server stops it at once, with nothing to clean up.
    access.set(alice, { all: [], servers: {} })
    svc.notify({ ...crashed('survival'), server: 'survival', title: 'again' })
    await svc.idle()
    expect(calls).toHaveLength(1)
  })

  it('sends machine-wide events by the same rules', async () => {
    const { svc, calls, alice, bob } = setup()
    await svc.addPersonal(alice, input())
    await svc.addPersonal(bob, input({ events: ['update.flytower', 'disk.full'] }))
    svc.notify({ kind: 'update.flytower', title: 'Flytower 9.9.9', severity: 'info' })
    svc.disk(90, 100)
    await svc.idle()
    const titles = calls.map((c) => (c.body as { embeds: { title: string }[] }).embeds[0]!.title)
    // Bob gets the update and the disk; Alice only the disk.
    expect(titles.sort()).toEqual([
      'Flytower 9.9.9',
      'The disk is 85% full',
      'The disk is 85% full',
    ])
  })

  it('keeps each person to their own channels', async () => {
    const { svc, alice, bob } = setup()
    const mine = await svc.addPersonal(alice, input())
    expect(svc.personalChannels(bob)).toEqual([])
    expect(() => svc.removePersonal(bob, mine.id)).toThrow('No such notification channel.')
    await expect(svc.updatePersonal(bob, mine.id, input())).rejects.toThrow(NotifyError)
    await expect(svc.testPersonal(bob, { ...input(), url: undefined }, mine.id)).rejects.toThrow(
      NotifyError,
    )
    // Names only need to be unique per person.
    await svc.addPersonal(bob, input())
    await expect(svc.addPersonal(alice, input())).rejects.toThrow('already have')
  })

  it('stops when the account is removed, and forgets deleted servers', async () => {
    const { db, svc, calls, alice } = setup()
    const c = await svc.addPersonal(alice, input({ servers: ['survival'] }))
    expect(svc.wants('server.crashed')).toBe(true)
    svc.forgetServer('survival')
    expect(svc.personalChannels(alice)[0]!.servers).toEqual([])
    db.delete(schema.users).where(eq(schema.users.id, alice)).run()
    expect(svc.personalChannels(alice)).toEqual([])
    expect(svc.wants('server.crashed')).toBe(false)
    svc.notify(crashed('survival'))
    await svc.idle()
    expect(calls).toHaveLength(0)
    expect(c.id).toBeGreaterThan(0)
  })

  it('caps how many a person can have', async () => {
    const { svc, alice } = setup()
    for (let i = 0; i < 10; i++) await svc.addPersonal(alice, input({ name: `n${i}` }))
    await expect(svc.addPersonal(alice, input({ name: 'one more' }))).rejects.toThrow('up to 10')
  })

  it('refuses at delivery a saved name that now points somewhere private', async () => {
    const { svc, calls, alice, hosts } = setup()
    await svc.addPersonal(alice, input({ kind: 'ntfy', url: NTFY }))
    hosts['ntfy.example.com'] = ['192.168.1.10']
    svc.notify(crashed('survival'))
    await svc.idle()
    expect(calls).toHaveLength(0)
    expect(svc.personalChannels(alice)[0]!.lastError).toContain('private network')
  })

  it('refuses a test to a saved name that now points somewhere private', async () => {
    const { svc, calls, alice, hosts } = setup()
    const c = await svc.addPersonal(alice, input({ kind: 'ntfy', url: NTFY }))
    hosts['ntfy.example.com'] = ['10.0.0.9']
    await expect(
      svc.testPersonal(alice, { ...input({ kind: 'ntfy' }), url: undefined }, c.id),
    ).rejects.toThrow('private network')
    expect(calls).toHaveLength(0)
  })

  it('tells private addresses apart', () => {
    for (const ip of ['10.1.2.3', '172.20.0.1', '192.168.0.1', '127.0.0.1', '169.254.1.1']) {
      expect(isLocalAddress(ip)).toBe(true)
    }
    for (const ip of ['100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) {
      expect(isLocalAddress(ip)).toBe(true)
    }
    // IPv4 inside IPv6, in the hex form new URL() writes, and the old IPv4-compatible form.
    for (const ip of [
      '::ffff:7f00:1',
      '::ffff:a00:1',
      '::ffff:c0a8:101',
      '::7f00:1',
      '::10.0.0.1',
    ]) {
      expect(isLocalAddress(ip)).toBe(true)
    }
    expect(isLocalAddress('::ffff:101:101')).toBe(false)
    for (const ip of ['203.0.113.7', '1.1.1.1', '2606:4700::1111', '::ffff:1.1.1.1']) {
      expect(isLocalAddress(ip)).toBe(false)
    }
  })
})
