import { describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  ProviderError,
  SourceDown,
  type ContentProvider,
  type LoaderProvider,
  type ResolvedContent,
} from '@flytower/providers'
import { openDb } from '../server/db'
import { parseStarter, Starters, starterVersion } from '../server/starters/load'
import { MAX_SAVED, SavedStarters, starterFromSpec } from '../server/starters/saved'
import { setSetting } from '../server/settings'
import { ServerSpec } from '../shared/spec'
import { SAVED_ID } from '../shared/starters'

const dir = join(import.meta.dir, '../server/starters')
const files = Object.fromEntries(
  readdirSync(dir)
    .filter((f) => f.endsWith('.yaml'))
    .map((f) => [f, readFileSync(join(dir, f), 'utf8')]),
)

describe('built-in starters', () => {
  it('all parse, in the planned order', () => {
    expect(new Starters(files).list().map((s) => s.id)).toEqual([
      'survival',
      'fast-survival',
      'creative-flat',
      'community',
      'small-machine',
    ])
  })

  it('are all in files.ts', () => {
    const bundled = readFileSync(join(dir, 'files.ts'), 'utf8')
    for (const f of Object.keys(files)) expect(bundled).toContain(`'${f}'`)
  })

  it('summarise loader, memory and content', () => {
    const fast = new Starters(files).list().find((s) => s.id === 'fast-survival')
    expect(fast).toMatchObject({ loader: 'fabric', memoryMb: 4096, content: 5 })
  })

  it('refuse a starter with a name, a bad file name or a stray key', () => {
    const ok = 'title: A\ndescription: B\nspec:\n  loader:\n    type: vanilla\n'
    expect(parseStarter(ok).ok).toBe(true)
    expect(parseStarter(ok + '  name: nope\n').ok).toBe(false)
    expect(parseStarter(ok + 'extra: 1\n').ok).toBe(false)
    expect(parseStarter(ok + '  displayName: Mine\n').ok).toBe(false)
    expect(parseStarter(ok + '  public:\n    enabled: true\n').ok).toBe(false)
    expect(() => new Starters({ 'blank.yaml': ok })).toThrow('bad file name')
    expect(() => new Starters({ 'x1.yaml': 'title: A\n' })).toThrow('Starter x1.yaml')
  })
})

describe('starter Minecraft version', () => {
  const loader = {
    async minecraftVersions() {
      return [
        { id: '26.5-pre1', stable: false },
        { id: '26.4', stable: true },
        { id: '26.3', stable: true },
        { id: '26.2', stable: true },
      ]
    },
  } as unknown as LoaderProvider

  /** A Modrinth stand-in where each project supports the listed releases. */
  function modrinth(supports: Record<string, string[]>): ContentProvider {
    return {
      id: 'modrinth',
      name: 'Modrinth',
      async resolve(ref, target) {
        if (!supports[ref.project]?.includes(target.minecraft)) {
          throw new ProviderError(`${ref.project} has no version for ${target.minecraft}.`)
        }
        return {
          source: 'modrinth',
          projectId: ref.project,
          slug: ref.project,
          title: ref.project,
          versionId: `${ref.project}-${target.minecraft}`,
          versionNumber: '1.0',
          kind: 'mod',
          filename: `${ref.project}.jar`,
          url: `https://cdn.example/${ref.project}.jar`,
          hash: { algorithm: 'sha512', value: 'a'.repeat(128) },
          size: 1,
          dependencies: [],
          incompatible: [],
        } as unknown as ResolvedContent
      },
    } as ContentProvider
  }

  const starter = (content: string[]) =>
    new Starters({
      'xy.yaml': `title: X\ndescription: Y\nspec:\n  loader:\n    type: fabric\n  content:\n${content.map((c) => `    - modrinth: ${c}\n`).join('')}`,
    }).get('xy')!

  it('is the newest release when there is no content', async () => {
    const s = new Starters(files).get('survival')!
    expect(await starterVersion(s, { loader, modrinth: modrinth({}) })).toEqual({
      minecraft: '26.4',
      newest: '26.4',
    })
  })

  it('is the newest release everything supports', async () => {
    const m = modrinth({ lithium: ['26.4', '26.3', '26.2'], c2me: ['26.3', '26.2'] })
    expect(await starterVersion(starter(['lithium', 'c2me']), { loader, modrinth: m })).toEqual({
      minecraft: '26.3',
      newest: '26.4',
    })
  })

  it('stops at the first release when Modrinth is down, rather than walking on', async () => {
    const tried: string[] = []
    const down = {
      id: 'modrinth',
      name: 'Modrinth',
      async resolve(_ref: unknown, target: { minecraft: string }) {
        tried.push(target.minecraft)
        throw new SourceDown("Couldn't reach Modrinth. Check the server's internet connection.")
      },
    } as unknown as ContentProvider
    await expect(starterVersion(starter(['lithium']), { loader, modrinth: down })).rejects.toThrow(
      "Couldn't reach Modrinth",
    )
    expect(tried).toEqual(['26.4'])
  })

  it('is null when nothing recent runs it all', async () => {
    const m = modrinth({ lithium: ['26.4'], c2me: ['26.2'] })
    expect(
      (await starterVersion(starter(['lithium', 'c2me']), { loader, modrinth: m })).minecraft,
    ).toBeNull()
  })
})

describe('saved starters', () => {
  const spec = ServerSpec.parse({
    name: 'nnt',
    displayName: 'New Theatre',
    loader: { type: 'fabric', minecraft: '26.3' },
    memory: '6G',
    port: 25570,
    hostname: 'mc.example.com',
    properties: { difficulty: 'hard' },
    content: [{ modrinth: 'lithium' }, { modrinth: 'chunky', version: '1.5.0' }],
    public: { enabled: true },
  })

  it('keep the setup but not the server', () => {
    const s = starterFromSpec(spec, 'Theatre', 'Like the theatre.')
    expect(s.spec).toMatchObject({
      loader: { type: 'fabric', minecraft: '26.3' },
      memory: 6144,
      properties: { difficulty: 'hard' },
      content: [{ modrinth: 'lithium' }, { modrinth: 'chunky', version: '1.5.0' }],
    })
    for (const key of ['name', 'displayName', 'port', 'hostname', 'public']) {
      expect(s.spec).not.toHaveProperty(key)
    }
  })

  it('save, list newest first, rename, download and delete', () => {
    const store = new SavedStarters(openDb(':memory:'))
    const a = store.add(starterFromSpec(spec, 'A', 'First.'))
    const b = store.add(starterFromSpec(spec, 'B', 'Second.'))
    expect(a).toMatch(SAVED_ID)
    expect(store.list().map((s) => [s.title, s.mine])).toEqual([
      ['B', true],
      ['A', true],
    ])
    expect(store.rename(a, 'A2', 'Renamed.')).toBe(true)
    expect(store.get(a)?.title).toBe('A2')
    const yaml = store.yaml(a)!
    expect(parseStarter(yaml).ok).toBe(true)
    expect(yaml).toContain('memory: 6G')
    expect(yaml).not.toContain('game:')
    expect(store.remove(b)).toBe(true)
    expect(store.remove(b)).toBe(false)
    expect(store.list().map((s) => s.title)).toEqual(['A2'])
  })

  it('count only the ones that still read towards the limit', () => {
    const db = openDb(':memory:')
    const store = new SavedStarters(db)
    const broken = Array.from({ length: MAX_SAVED }, (_, i) => ({
      id: `saved-${String(i).padStart(8, '0')}`,
      yaml: 'title: [',
      savedAt: '2026-01-01T00:00:00Z',
    }))
    setSetting(db, 'starters.saved', broken)
    expect(store.list()).toEqual([])
    expect(store.add(starterFromSpec(spec, 'A', 'First.'))).toMatch(SAVED_ID)
  })

  it('keep the version a saved starter names', async () => {
    const loader = {
      minecraftVersions: async () => [{ id: '26.4', stable: true }],
    } as unknown as LoaderProvider
    const s = starterFromSpec(spec, 'T', 'D.')
    expect(await starterVersion(s, { loader, modrinth: {} as ContentProvider })).toEqual({
      minecraft: '26.3',
      newest: '26.4',
      kept: true,
    })
  })
})
