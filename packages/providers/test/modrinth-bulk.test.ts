import { describe, expect, test } from 'bun:test'
import { modrinthProvider, ProviderError, type Fetch } from '../src/index.ts'

const target = { loader: 'fabric' as const, minecraft: '26.3' }
const hash = (s: string) => new Bun.CryptoHasher('sha512').update(s).digest('hex')
const OLD = hash('lithium 0.18')
const NEW = hash('lithium 0.19')
const UNKNOWN = hash('a jar Modrinth never saw')

const version = (id: string, projectId: string, number: string, type = 'release') => ({
  id,
  project_id: projectId,
  version_number: number,
  version_type: type,
  loaders: ['fabric'],
  game_versions: ['26.3'],
  date_published: '2026-11-01T00:00:00Z',
  files: [
    {
      url: `https://cdn.modrinth.com/data/${projectId}/${id}.jar`,
      filename: `${id}.jar`,
      primary: true,
      size: 9,
      hashes: { sha512: hash(`${id} file`), sha1: 'x' },
    },
  ],
  dependencies: [],
})

const LITHIUM = {
  id: 'P_lith',
  slug: 'lithium',
  title: 'Lithium',
  project_type: 'mod',
  server_side: 'optional',
  loaders: ['fabric'],
}

interface Call {
  method: string
  path: string
  body?: Record<string, unknown>
  ua: string | null
}

/** A recorded bulk answer: newest release Lith0019 for the old file, newest beta for NEW. */
function fake(calls: Call[], status = 200): Fetch {
  return async (input, init) => {
    const url = new URL(String(input))
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({
      method: init?.method ?? 'GET',
      path: url.pathname + url.search,
      body,
      ua: new Headers(init?.headers).get('user-agent'),
    })
    if (status !== 200) return new Response('', { status })
    if (url.pathname === '/v2/version_files/update') {
      const types = (body.version_types as string[] | undefined) ?? ['release', 'beta', 'alpha']
      const out: Record<string, unknown> = {}
      for (const h of body.hashes as string[]) {
        if (h === OLD && types.includes('release'))
          out[h] = version('Lith0019', 'P_lith', 'mc26.3-0.19')
        if (h === NEW && types.includes('beta'))
          out[h] = version('Lith0020', 'P_lith', 'mc26.3-0.20-beta', 'beta')
      }
      return Response.json(out)
    }
    if (url.pathname === '/v2/projects') return Response.json([LITHIUM])
    if (url.pathname === '/v2/versions') {
      const ids = JSON.parse(url.searchParams.get('ids')!) as string[]
      return Response.json(ids.map((id) => version(id, 'P_lith', `${id}-n`)))
    }
    return new Response('', { status: 404 })
  }
}

describe('modrinth bulk update check', () => {
  test('sends one request with the hashes, loaders, version and channels', async () => {
    const calls: Call[] = []
    const m = modrinthProvider(fake(calls))
    const found = await m.latestByHashes!([OLD, NEW, UNKNOWN, OLD, 'not-a-hash'], {
      loaders: ['fabric'],
      minecraft: '26.3',
      channels: ['release'],
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      method: 'POST',
      path: '/v2/version_files/update',
      body: {
        hashes: [OLD, NEW, UNKNOWN],
        algorithm: 'sha512',
        loaders: ['fabric'],
        game_versions: ['26.3'],
        version_types: ['release'],
      },
    })
    expect(calls[0]!.ua).toStartWith('flytower')
    expect([...found]).toEqual([
      [
        OLD,
        {
          projectId: 'P_lith',
          versionId: 'Lith0019',
          versionNumber: 'mc26.3-0.19',
          channel: 'release',
        },
      ],
    ])
  })

  test('leaves the channel filter out unless asked, and maps betas', async () => {
    const calls: Call[] = []
    const found = await modrinthProvider(fake(calls)).latestByHashes!([NEW], {
      loaders: ['fabric'],
      minecraft: '26.3',
    })
    expect(calls[0]!.body).not.toHaveProperty('version_types')
    expect(found.get(NEW)).toMatchObject({ versionId: 'Lith0020', channel: 'beta' })
  })

  test('splits very long lists, and sends nothing for none', async () => {
    const calls: Call[] = []
    const m = modrinthProvider(fake(calls))
    const many = Array.from({ length: 501 }, (_, i) => hash(`jar ${i}`))
    await m.latestByHashes!(many, { loaders: ['fabric'], minecraft: '26.3' })
    expect(calls.map((c) => (c.body!.hashes as string[]).length)).toEqual([500, 1])
    calls.length = 0
    expect((await m.latestByHashes!([], { loaders: ['fabric'], minecraft: '26.3' })).size).toBe(0)
    expect(calls).toEqual([])
  })

  test('a version it returned resolves without another request', async () => {
    const calls: Call[] = []
    const m = modrinthProvider(fake(calls))
    await m.prime!({ projects: ['P_lith'], versions: [] })
    await m.latestByHashes!([OLD], { loaders: ['fabric'], minecraft: '26.3' })
    calls.length = 0
    const r = await m.resolve({ project: 'lithium', version: 'Lith0019' }, target)
    expect(r.versionNumber).toBe('mc26.3-0.19')
    expect(calls).toEqual([])
  })

  test('prime fills the cache, so locked items resolve with no requests', async () => {
    const calls: Call[] = []
    const m = modrinthProvider(fake(calls))
    await m.prime!({ projects: ['P_lith', 'P_lith'], versions: ['LithOld1'] })
    expect(calls.map((c) => c.path)).toEqual([
      `/v2/projects?ids=${encodeURIComponent('["P_lith"]')}`,
      `/v2/versions?ids=${encodeURIComponent('["LithOld1"]')}`,
    ])
    calls.length = 0
    // By slug, as a spec names it, and by id, as a dependency does.
    await m.resolve({ project: 'lithium', version: 'LithOld1' }, target)
    await m.resolve({ project: 'P_lith', version: 'LithOld1' }, target)
    expect(calls).toEqual([])
  })

  test('errors read like the other Modrinth calls, and prime shrugs them off', async () => {
    const busy = modrinthProvider(fake([], 429))
    const err = await busy.latestByHashes!([OLD], { loaders: ['fabric'], minecraft: '26.3' }).catch(
      (e) => e,
    )
    expect(err).toBeInstanceOf(ProviderError)
    expect(err.message).toBe('Modrinth is busy. Try again in a minute.')
    await busy.prime!({ projects: ['P_lith'], versions: ['LithOld1'] })

    const offline = modrinthProvider(async () => {
      throw new TypeError('fetch failed')
    })
    expect(
      offline.latestByHashes!([OLD], { loaders: ['fabric'], minecraft: '26.3' }),
    ).rejects.toThrow("Couldn't reach Modrinth")
  })
})
