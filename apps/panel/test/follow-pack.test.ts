import { describe, expect, it } from 'bun:test'
import type { ModpackVersion, PackProject } from '@flytower/providers'
import { findPackUpdate, specForPackUpdate } from '../server/modpacks/follow'
import type { PackItem, PackPlan } from '../server/modpacks/mrpack'
import { ServerSpec } from '../shared/spec'

const version = (id: string, published: string, channel: ModpackVersion['channel'] = 'release') =>
  ({
    versionId: id,
    versionNumber: id.toUpperCase(),
    name: id,
    channel,
    published,
    minecraft: ['26.3'],
    loaders: ['fabric'],
    file: { url: 'https://cdn.modrinth.com/x.mrpack', filename: 'x.mrpack', size: 1, sha512: 'a' },
  }) satisfies ModpackVersion

function source(versions: ModpackVersion[]) {
  return {
    modpackVersions: async () => versions,
    projects: async () => [{ id: 'P', slug: 'hermit', title: 'Hermit Pack' } as PackProject],
  }
}

describe('finding a pack update', () => {
  it('offers the newest release', async () => {
    const s = source([version('v3', '2026-12-20'), version('v2', '2026-11-01')])
    expect(await findPackUpdate({ modrinth: 'hermit', version: 'v2' }, s)).toMatchObject({
      title: 'Hermit Pack',
      from: 'V2',
      to: 'V3',
    })
  })

  it('offers nothing when the server is on it, or on something newer', async () => {
    const s = source([version('v3', '2026-12-20'), version('b4', '2026-12-21', 'beta')])
    expect(await findPackUpdate({ modrinth: 'hermit', version: 'v3' }, s)).toBeNull()
    expect(await findPackUpdate({ modrinth: 'hermit', version: 'b4' }, s)).toBeNull()
  })
})

describe('the spec for a pack update', () => {
  const item = (slug: string, v: string): PackItem => ({
    title: slug,
    versionNumber: v,
    item: { modrinth: slug, version: v, kind: 'mod' },
  })
  const plan = (required: PackItem[], optional: PackItem[], minecraft = '26.3'): PackPlan => ({
    name: 'Hermit',
    version: '1',
    summary: null,
    loader: 'fabric',
    minecraft,
    loaderVersion: '0.20.1',
    required,
    optional,
    skipped: [],
    problems: [],
  })

  it("swaps the pack's mods, keeps hand-added ones and declined optional ones off", () => {
    const spec = ServerSpec.parse({
      name: 'hermit',
      loader: { type: 'fabric', minecraft: '26.3', version: '0.20.1' },
      content: [
        { modrinth: 'lithium', version: 'a1', kind: 'mod' },
        { modrinth: 'old-mod', version: 'o1', kind: 'mod' },
        { modrinth: 'my-own', version: 'm1' },
      ],
      pack: { modrinth: 'hermit', version: 'v2' },
    })
    const before = plan([item('lithium', 'a1'), item('old-mod', 'o1')], [item('emi', 'e1')])
    const after = plan(
      [item('lithium', 'a2'), item('new-mod', 'n1')],
      [item('emi', 'e2'), item('jei', 'j1')],
      '26.4',
    )
    const next = specForPackUpdate(spec, before, after, { modrinth: 'hermit', version: 'v3' })
    expect(next.loader).toEqual({ type: 'fabric', minecraft: '26.4', version: '0.20.1' })
    expect(next.pack).toEqual({ modrinth: 'hermit', version: 'v3' })
    expect(next.content.map((c) => ('modrinth' in c ? `${c.modrinth}@${c.version}` : ''))).toEqual([
      'my-own@m1',
      'lithium@a2',
      'new-mod@n1',
      'jei@j1',
    ])
    expect(ServerSpec.safeParse(next).success).toBe(true)
  })

  it('keeps a pack mod switched off on the Content tab off', () => {
    const spec = ServerSpec.parse({
      name: 'hermit',
      loader: { type: 'fabric', minecraft: '26.3' },
      content: [
        { modrinth: 'lithium', version: 'a1', kind: 'mod', enabled: false },
        { modrinth: 'emi', version: 'e1', kind: 'mod', enabled: false },
      ],
      pack: { modrinth: 'hermit', version: 'v2' },
    })
    const before = plan([item('lithium', 'a1')], [item('emi', 'e1')])
    const after = plan([item('lithium', 'a2')], [item('emi', 'e2')])
    const next = specForPackUpdate(spec, before, after, { modrinth: 'hermit', version: 'v3' })
    expect(next.content).toEqual([
      { modrinth: 'lithium', version: 'a2', kind: 'mod', enabled: false },
      { modrinth: 'emi', version: 'e2', kind: 'mod', enabled: false },
    ])
  })
})
