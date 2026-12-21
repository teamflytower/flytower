import { describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HashMatch, ModpackVersion, PackProject } from '@flytower/providers'
import { PackIndex, planPack, refusedOverride } from '../server/modpacks/mrpack'
import { PACK_ID, PackError, PackStage } from '../server/modpacks/service'
import { entriesFor, writeZip } from '../server/zip'

const h = (c: string) => c.repeat(128)

function index(extra: Partial<PackIndex> = {}): PackIndex {
  return {
    formatVersion: 1,
    game: 'minecraft',
    versionId: '2.0',
    name: 'Pack',
    dependencies: { minecraft: '26.3', 'fabric-loader': '0.17.0' },
    files: [
      {
        path: 'mods/lithium.jar',
        hashes: { sha512: h('a') },
        env: { client: 'required', server: 'required' },
      },
      {
        path: 'mods/sodium.jar',
        hashes: { sha512: h('b') },
        env: { client: 'required', server: 'unsupported' },
      },
      {
        path: 'mods/chunky.jar',
        hashes: { sha512: h('c') },
        env: { client: 'optional', server: 'optional' },
      },
      { path: 'mods/secret.jar', hashes: { sha512: h('d') } },
      { path: 'resourcepacks/x.zip', hashes: { sha512: h('e') } },
      { path: 'datapacks/statues.zip', hashes: { sha512: h('9') } },
      { path: 'mods/emi.jar', hashes: { sha512: h('f') } },
    ],
    ...extra,
  }
}

const matches: Record<string, HashMatch> = {
  [h('a')]: { projectId: 'LITH', versionId: 'v1', versionNumber: '0.27' },
  [h('c')]: { projectId: 'CHUN', versionId: 'v2', versionNumber: '1.5' },
  [h('f')]: { projectId: 'EMI', versionId: 'v3', versionNumber: '1.1' },
  [h('9')]: { projectId: 'STAT', versionId: 'v4', versionNumber: '2.18' },
}
const projects: PackProject[] = [
  {
    id: 'LITH',
    slug: 'lithium',
    title: 'Lithium',
    projectType: 'mod',
    clientSide: 'optional',
    serverSide: 'optional',
  },
  {
    id: 'CHUN',
    slug: 'chunky',
    title: 'Chunky',
    projectType: 'mod',
    clientSide: 'optional',
    serverSide: 'optional',
  },
  // Marked client-only on Modrinth even though the pack didn't say.
  {
    id: 'EMI',
    slug: 'emi',
    title: 'EMI',
    projectType: 'mod',
    clientSide: 'required',
    serverSide: 'unsupported',
  },
]
const deps = {
  byHashes: async (hs: string[]) =>
    new Map(hs.flatMap((x) => (matches[x] ? [[x, matches[x]!]] : []))),
  projects: async (ids: string[]) => projects.filter((p) => ids.includes(p.id)),
}

describe('planning a modpack', () => {
  it('pins Modrinth mods, keeps optional ones apart and says what it left out', async () => {
    const plan = await planPack(index(), deps)
    expect(plan).toMatchObject({
      loader: 'fabric',
      minecraft: '26.3',
      loaderVersion: '0.17.0',
      problems: [],
    })
    expect(plan.required.map((i) => i.item)).toEqual([
      { modrinth: 'lithium', version: 'v1', kind: 'mod' },
      { modrinth: 'STAT', version: 'v4', kind: 'datapack' },
    ])
    expect(plan.optional.map((i) => i.title)).toEqual(['Chunky'])
    expect(plan.skipped).toEqual([
      { path: 'mods/sodium.jar', reason: "Only for players' games, not servers." },
      { path: 'resourcepacks/x.zip', reason: 'Not something a server runs.' },
      { path: 'mods/secret.jar', reason: "Not on Modrinth, so it can't be checked." },
      { path: 'mods/emi.jar', reason: "Only for players' games, not servers." },
    ])
  })

  it('takes Quilt and NeoForge packs, and refuses Forge ones', async () => {
    for (const [dep, loader] of [
      ['quilt-loader', 'quilt'],
      ['neoforge', 'neoforge'],
    ] as const) {
      const plan = await planPack(
        index({ dependencies: { minecraft: '26.3', [dep]: '1.0' } }),
        deps,
      )
      expect(plan).toMatchObject({ loader, loaderVersion: '1.0', problems: [] })
    }
    const forge = await planPack(
      index({ dependencies: { minecraft: '1.20.1', forge: '47.1' } }),
      deps,
    )
    expect(forge.problems).toEqual(["This is a Forge pack, which Flytower can't run."])
  })

  it('never copies code or what Flytower writes', () => {
    expect(refusedOverride('mods/extra.jar')).toContain('never copied')
    expect(refusedOverride('server.properties')).toBe('Flytower writes this itself.')
    expect(refusedOverride('libraries/x/y.txt')).toBe('Flytower downloads these itself.')
    for (const f of ['ops.json', 'whitelist.json', 'banned-players.json', 'Banned-IPs.json']) {
      expect(refusedOverride(f)).toContain('up to you')
    }
    expect(refusedOverride('config/lithium.properties')).toBeNull()
  })
})

describe('staging a modpack', () => {
  async function mrpack(files: Record<string, string>) {
    const src = mkdtempSync(join(tmpdir(), 'ft-mrpack-src-'))
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(join(src, name, '..'), { recursive: true })
      writeFileSync(join(src, name), body)
    }
    const out = join(mkdtempSync(join(tmpdir(), 'ft-mrpack-')), 'p.mrpack')
    const entries = (await entriesFor(src, 'x'))
      .filter((e) => e.name !== 'x/')
      .map((e) => ({ ...e, name: e.name.slice(2) }))
    await writeZip(entries, out)
    return Bun.file(out).stream()
  }

  const stage = () =>
    new PackStage({
      dir: mkdtempSync(join(tmpdir(), 'ft-stage-')),
      modrinth: { ...deps, modpackVersions: async () => [] as ModpackVersion[] },
    })

  it('unpacks, plans and sorts the override files', async () => {
    const s = stage()
    const staged = await s.fromUpload(
      'pack.mrpack',
      await mrpack({
        'modrinth.index.json': JSON.stringify(index()),
        'overrides/config/a.txt': 'client',
        'overrides/mods/extra.jar': 'code',
        'server-overrides/config/a.txt': 'server',
        'server-overrides/server.properties': 'motd=x',
      }),
    )
    expect(staged.id).toMatch(PACK_ID)
    expect(staged.plan.required).toHaveLength(2)
    expect(staged.files).toEqual({ count: 1, bytes: 6 })
    expect(staged.refused.map((r) => r.path)).toEqual(['mods/extra.jar', 'server.properties'])
    expect(await readFile(join(s.serverFiles(staged.id), 'config/a.txt'), 'utf8')).toBe('server')
    expect(await s.get(staged.id)).toEqual(staged)
  })

  it('refuses a zip that is not a Modrinth pack', async () => {
    const s = stage()
    expect(s.fromUpload('x.mrpack', await mrpack({ 'readme.txt': 'hi' }))).rejects.toThrow(
      PackError,
    )
  })
})
