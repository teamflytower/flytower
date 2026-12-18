/**
 * server/utils/stats.ts: the glue between a server's stats settings, the log-driven sessions,
 * the daily snapshot and the public leaderboards. The pieces it joins have their own tests
 * (stats-*.test.ts); these check the joins.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  spyOn,
  test,
} from 'bun:test'
import { eq } from 'drizzle-orm'
import { offlineUuid } from '@flytower/providers'
import { openDb, schema, type Db } from '../server/db'
import { defaultPublicPage, type PublicPage } from '../shared/public-page'
import { freshImport, installAutoImports, setGlobals } from './helpers/harness'

const STEVE = '069a79f4-44e9-4726-a5be-fca90e38aaf5'
const ALEX = '853c80ef-3c37-49fd-aa49-938b674adae6'

let db: Db
let restore: () => void
let userCache: unknown = []
let properties: Record<string, string> | Error = {}
// A fresh copy of the module, so its sessions and snapshot use this file's database.
let stats: typeof import('../server/utils/stats')

beforeAll(async () => {
  installAutoImports()
  db = openDb(':memory:')
  const listeners = { listenLines: () => {}, listen: () => {} }
  restore = setGlobals({
    useDb: () => db,
    useLogWatcher: () => listeners,
    readUserCache: async () => userCache,
    readProperties: async () => {
      if (properties instanceof Error) throw properties
      return properties
    },
    worldDir: async () => '/nowhere',
  })
  stats = await freshImport<typeof import('../server/utils/stats')>(
    new URL('../server/utils/stats.ts', import.meta.url),
    'stats-util',
  )
  for (const [i, [name, timezone]] of [
    ['survival', 'Europe/London'],
    ['tokyo', 'Asia/Tokyo'],
    ['broken', 'Not/AZone'],
  ].entries()) {
    db.insert(schema.servers)
      .values({
        name: name!,
        displayName: name!,
        loader: 'vanilla',
        mcVersion: '1.21.4',
        javaMajor: 21,
        memoryMb: 1024,
        port: 25565 + i,
        rconPort: 25575 + i,
        rconPassword: 'x',
        eulaAcceptedAt: new Date(),
        timezone,
      } as typeof schema.servers.$inferInsert)
      .run()
  }
})

afterAll(() => restore())

afterEach(() => {
  setSystemTime()
  userCache = []
  properties = {}
  for (const name of ['survival', 'tokyo', 'broken'])
    db.update(schema.servers).set({ stats: null }).where(eq(schema.servers.name, name)).run()
})

const setStats = (server: string, value: unknown) =>
  db
    .update(schema.servers)
    .set({ stats: value as never })
    .where(eq(schema.servers.name, server))
    .run()

describe('statsSettings and statsInclude', () => {
  test('defaults to on for everyone, and for a server that has gone', () => {
    expect(stats.statsSettings('survival')).toEqual({ enabled: true, leaveOut: [] })
    expect(stats.statsSettings('nowhere')).toEqual({ enabled: true, leaveOut: [] })
    expect(stats.statsInclude('survival', STEVE)).toBe(true)
  })

  test('nobody is counted on a server with stats off', () => {
    setStats('survival', { enabled: false, leaveOut: [] })
    expect(stats.statsInclude('survival', null)).toBe(false)
    expect(stats.statsInclude('survival', STEVE)).toBe(false)
  })

  test('a left-out player is not counted, everyone else is', () => {
    setStats('survival', { enabled: true, leaveOut: [{ uuid: STEVE, name: 'Steve' }] })
    expect(stats.statsInclude('survival', STEVE)).toBe(false)
    expect(stats.statsInclude('survival', ALEX)).toBe(true)
    // Without a UUID the question is only whether the server keeps stats.
    expect(stats.statsInclude('survival', null)).toBe(true)
  })

  test('settings that no longer parse fall back to the defaults', () => {
    setStats('survival', { enabled: 'yes please' })
    expect(stats.statsSettings('survival')).toEqual({ enabled: true, leaveOut: [] })
  })
})

describe('statsChanged', () => {
  test('turning stats off stops recording; leaving it on does not', () => {
    const stop = spyOn(stats.useSessions(), 'stopRecording').mockResolvedValue(undefined)
    setStats('survival', { enabled: false, leaveOut: [] })
    stats.statsChanged('survival', { enabled: true, leaveOut: [] })
    expect(stop).toHaveBeenCalledWith('survival')
    stop.mockClear()
    stats.statsChanged('survival', { enabled: false, leaveOut: [] })
    expect(stop).not.toHaveBeenCalled()
    stop.mockRestore()
  })

  test('only players newly left out have their stats forgotten', () => {
    const forget = spyOn(stats.useSessions(), 'forgetPlayer').mockResolvedValue(undefined)
    const drop = spyOn(stats.useStatsSnapshot(), 'forget').mockImplementation(() => {})
    const steve = { uuid: STEVE, name: 'Steve' }
    setStats('survival', { enabled: true, leaveOut: [steve, { uuid: ALEX, name: 'Alex' }] })
    stats.statsChanged('survival', { enabled: true, leaveOut: [steve] })
    expect(forget.mock.calls).toEqual([['survival', ALEX]])
    expect(drop.mock.calls).toEqual([['survival', ALEX]])
    forget.mockRestore()
    drop.mockRestore()
  })
})

describe('lookupPlayerUuid', () => {
  test('finds a name in usercache.json whatever its case, as a lower-case UUID', async () => {
    userCache = [{ name: 'junk' }, { name: 'Steve', uuid: STEVE.toUpperCase() }]
    expect(await stats.lookupPlayerUuid('survival', 'STEVE')).toBe(STEVE)
  })

  test('works the UUID out on an offline-mode server', async () => {
    properties = { 'online-mode': 'false' }
    expect(await stats.lookupPlayerUuid('survival', 'Steve')).toBe(offlineUuid('Steve'))
  })

  test('gives up on an online server, or when the properties can’t be read', async () => {
    properties = { 'online-mode': 'true' }
    expect(await stats.lookupPlayerUuid('survival', 'Steve')).toBeNull()
    properties = new Error('no such file')
    expect(await stats.lookupPlayerUuid('survival', 'Steve')).toBeNull()
    userCache = { not: 'a list' }
    expect(await stats.lookupPlayerUuid('survival', 'Steve')).toBeNull()
  })
})

describe('takeStatsSnapshots', () => {
  const taken = async (at: string) => {
    setSystemTime(new Date(at))
    const take = spyOn(stats.useStatsSnapshot(), 'take').mockResolvedValue(0)
    await stats.takeStatsSnapshots()
    const servers = take.mock.calls.map((c) => c[0]).sort()
    take.mockRestore()
    return servers
  }

  test("takes each server's snapshot at 03:xx in its own time zone", async () => {
    // 03:30 in London in winter is 03:30 UTC (so the broken zone, read as UTC, is due too).
    expect(await taken('2026-12-18T03:30:00Z')).toEqual(['broken', 'survival'])
    // 03:30 in Tokyo is 18:30 UTC the day before.
    expect(await taken('2026-12-17T18:30:00Z')).toEqual(['tokyo'])
    // In summer London is an hour ahead of UTC.
    expect(await taken('2026-07-01T02:30:00Z')).toEqual(['survival'])
    expect(await taken('2026-12-18T12:30:00Z')).toEqual([])
  })

  test('skips a server with stats off', async () => {
    setStats('survival', { enabled: false, leaveOut: [] })
    expect(await taken('2026-12-18T03:30:00Z')).toEqual(['broken'])
  })

  test('one failure does not stop the others', async () => {
    setSystemTime(new Date('2026-12-18T03:30:00Z'))
    const quiet = spyOn(console, 'error').mockImplementation(() => {})
    const take = spyOn(stats.useStatsSnapshot(), 'take').mockImplementation(async (server) => {
      if (server === 'broken') throw new Error('disk full')
      return 0
    })
    await stats.takeStatsSnapshots()
    expect(take.mock.calls.map((c) => c[0]).sort()).toEqual(['broken', 'survival'])
    expect(quiet).toHaveBeenCalledTimes(1)
    take.mockRestore()
    quiet.mockRestore()
  })
})

describe('public leaderboards', () => {
  const page = (over: Partial<PublicPage['show']> = {}): PublicPage => {
    const p = defaultPublicPage()
    return {
      ...p,
      enabled: true,
      show: { ...p.show, leaderboard: true, players: 'names', ...over },
    }
  }

  test('none unless the page shows names and a leaderboard, and stats are on', async () => {
    expect(await stats.publicLeaderboards('survival', page(), 'all')).not.toBeNull()
    expect(
      await stats.publicLeaderboards('survival', page({ leaderboard: false }), 'all'),
    ).toBeNull()
    expect(await stats.publicLeaderboards('survival', page({ players: 'count' }), 'all')).toBeNull()
    setStats('survival', { enabled: false, leaveOut: [] })
    expect(await stats.publicLeaderboards('survival', page(), 'all')).toBeNull()
  })

  test('are worked out once, and again when the settings change', async () => {
    const p = page()
    const first = stats.publicBoards('tokyo', p)
    expect(stats.publicBoards('tokyo', p)).toBe(first)
    setStats('tokyo', { enabled: true, leaveOut: [{ uuid: STEVE, name: 'Steve' }] })
    const second = stats.publicBoards('tokyo', p)
    expect(second).not.toBe(first)
    expect(stats.publicBoards('tokyo', { ...p, show: { ...p.show, leaderboard: false } })).not.toBe(
      second,
    )
  })

  test("a failure isn't kept, so the next ask tries again", async () => {
    const totals = spyOn(stats.useStatsSnapshot(), 'totals').mockImplementationOnce(() => {
      throw new Error('database locked')
    })
    const failed = stats.publicBoards('broken', page())
    await expect(failed).rejects.toThrow('database locked')
    const again = stats.publicBoards('broken', page())
    expect(again).not.toBe(failed)
    expect(Object.keys(await again).sort()).toEqual(['all', 'month', 'week'])
    totals.mockRestore()
  })
})
