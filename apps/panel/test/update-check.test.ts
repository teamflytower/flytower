import { describe, expect, it } from 'bun:test'
import type { ContentProvider, LatestByHashesOptions, LatestVersion } from '@flytower/providers'
import { ServerSpec } from '../shared/spec'
import type { Lock, LockedItem } from '../server/spec/lock'
import { missingBuilds, updateCandidates } from '../server/spec/update-check'

const item = (slug: string, extra: Partial<LockedItem> = {}): LockedItem => ({
  source: 'modrinth',
  projectId: `id-${slug}`,
  slug,
  title: slug[0]!.toUpperCase() + slug.slice(1),
  versionId: `${slug}-v1`,
  versionNumber: '1',
  kind: 'mod',
  path: `mods/${slug}.jar`,
  url: `https://cdn.test/${slug}`,
  sha256: '',
  sha512: `${slug}-hash`,
  size: 1,
  requiredBy: [],
  ...extra,
})
const lock = (...content: LockedItem[]): Lock => ({ version: 1, updatedAt: '', content })
const spec = (content: unknown[] = []) =>
  ServerSpec.parse({ name: 'survival', loader: { type: 'fabric', minecraft: '26.3' }, content })

/** Answers from a table: hash → channel → version id. */
function bulk(table: Record<string, Partial<Record<string, string>>>) {
  const calls: LatestByHashesOptions[] = []
  const provider = {
    latestByHashes: async (hashes: string[], opts: LatestByHashesOptions) => {
      calls.push(opts)
      const out = new Map<string, LatestVersion>()
      for (const h of hashes) {
        for (const channel of opts.channels ?? ['release', 'beta', 'alpha']) {
          const id = table[h]?.[channel]
          if (id) {
            out.set(h, { projectId: '', versionId: id, versionNumber: id, channel })
            break
          }
        }
      }
      return out
    },
  } as unknown as ContentProvider
  return { provider, calls }
}

describe('updateCandidates', () => {
  it('asks again for betas only for files with no release, in the plan’s order', async () => {
    const { provider, calls } = bulk({
      'a-hash': { release: 'a-v1' },
      // Only betas exist and the locked one is newest: no update.
      'b-hash': { beta: 'b-v1' },
      // A release came out after the locked beta: the plan prefers it.
      'c-hash': { release: 'c-v2', beta: 'c-v1' },
    })
    const got = await updateCandidates(lock(item('a'), item('b'), item('c')), spec(), provider)
    expect(got).toEqual(['id-c'])
    expect(calls.map((c) => c.channels)).toEqual([['release'], ['beta']])
  })

  it('sends files the source has no answer for, or no hash for, to the plan', async () => {
    const { provider } = bulk({})
    const got = await updateCandidates(
      lock(item('a'), item('b', { sha512: undefined })),
      spec(),
      provider,
    )
    expect(got).toEqual(['id-b', 'id-a'])
  })

  it('asks once per set of loaders, skips spec pins and URLs, and always plans other sources', async () => {
    const { provider, calls } = bulk({
      'a-hash': { release: 'a-v1' },
      'd-hash': { release: 'd-v9' },
    })
    const got = await updateCandidates(
      lock(
        item('a'),
        item('d', { kind: 'datapack', path: 'world/datapacks/d.zip' }),
        item('pinned'),
        item('vt', { source: 'vanillatweaks' }),
        item('web', { source: 'url' }),
      ),
      spec([{ modrinth: 'pinned', version: '1' }]),
      provider,
    )
    expect(got).toEqual(['id-vt', 'id-d'])
    expect(calls.map((c) => c.loaders)).toEqual([['fabric'], ['datapack']])
  })

  it('is null when the source has no bulk check', async () => {
    expect(await updateCandidates(lock(item('a')), spec(), {} as ContentProvider)).toBeNull()
  })
})

describe('missingBuilds', () => {
  it('names asked-for items with no build on any channel, and leaves dependencies alone', async () => {
    const { provider, calls } = bulk({ 'a-hash': { alpha: 'a-v5' } })
    const got = await missingBuilds(
      lock(item('a'), item('b'), item('lib', { requiredBy: ['A'] })),
      spec([{ modrinth: 'a' }, { modrinth: 'id-b' }]),
      '26.4',
      provider,
    )
    expect(got).toEqual(['B has no version for Fabric on Minecraft 26.4.'])
    expect(calls).toEqual([{ loaders: ['fabric'], minecraft: '26.4' }])
  })

  it('is null when an item has no hash to ask with', async () => {
    const { provider } = bulk({})
    expect(
      await missingBuilds(
        lock(item('a', { sha512: undefined })),
        spec([{ modrinth: 'a' }]),
        '26.4',
        provider,
      ),
    ).toBeNull()
  })
})
