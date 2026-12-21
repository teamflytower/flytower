import { describe, expect, test } from 'bun:test'
import { mkdtemp, exists } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createLoaders,
  downloadVerified,
  Mojang,
  neoforgeMinecraft,
  ProviderError,
  type Fetch,
} from '../src/index.ts'

const fixture = (name: string) => Bun.file(join(import.meta.dir, 'fixtures', name)).text()

const JAR = 'fake jar!'
const JAR_SHA1 = new Bun.CryptoHasher('sha1').update(JAR).digest('hex')

/** Serves the recorded upstream responses; anything else is a 404. */
function fixtureFetch(calls: string[] = []): Fetch {
  const routes: Record<string, () => Promise<string>> = {
    'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json': () =>
      fixture('manifest.json'),
    'https://piston-meta.mojang.com/v1/packages/bbb/26.3.json': async () =>
      (await fixture('version-26.3.json')).replace('SERVER_SHA1', JAR_SHA1),
    'https://piston-meta.mojang.com/v1/packages/ccc/1.16.5.json': () =>
      fixture('version-1.16.5.json'),
    'https://meta.fabricmc.net/v2/versions/game': () => fixture('fabric-game.json'),
    'https://meta.fabricmc.net/v2/versions/loader/26.3': () => fixture('fabric-loader-26.3.json'),
    'https://meta.fabricmc.net/v2/versions/loader/1.99': async () => '[]',
    'https://meta.fabricmc.net/v2/versions/installer': () => fixture('fabric-installer.json'),
    'https://piston-data.mojang.com/v1/objects/bbb/server.jar': async () => JAR,
    'https://fill.papermc.io/v3/projects/paper': () => fixture('paper-project.json'),
    'https://fill.papermc.io/v3/projects/paper/versions/26.3/builds': () =>
      fixture('paper-builds-26.3.json'),
    'https://fill.papermc.io/v3/projects/paper/versions/26.3': () =>
      fixture('paper-version-26.3.json'),
    'https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge': () =>
      fixture('neoforge-versions.json'),
    'https://maven.neoforged.net/releases/net/neoforged/neoforge/26.3.0.119/neoforge-26.3.0.119-installer.jar.sha256':
      async () => 'b'.repeat(64),
    'https://meta.quiltmc.org/v3/versions/game': () => fixture('quilt-game.json'),
    'https://meta.quiltmc.org/v3/versions/loader': () => fixture('quilt-loader.json'),
    'https://meta.quiltmc.org/v3/versions/installer': () => fixture('quilt-installer.json'),
    'https://api.purpurmc.org/v2/purpur': () => fixture('purpur-project.json'),
    'https://api.purpurmc.org/v2/purpur/26.3': () => fixture('purpur-26.3.json'),
    'https://api.purpurmc.org/v2/purpur/26.3/2662': () => fixture('purpur-26.3-2662.json'),
    'https://api.purpurmc.org/v2/purpur/26.3/2661': () => fixture('purpur-26.3-2661.json'),
  }
  return async (input) => {
    const url = String(input)
    calls.push(url)
    const route = routes[url]
    return route ? new Response(await route()) : new Response('nope', { status: 404 })
  }
}

describe('vanilla', () => {
  test('lists releases only unless snapshots are asked for', async () => {
    const { vanilla } = createLoaders(fixtureFetch())
    expect((await vanilla.minecraftVersions()).map((v) => v.id)).toEqual(['26.3', '1.16.5'])
    expect(await vanilla.minecraftVersions({ includeSnapshots: true })).toHaveLength(3)
  })

  test('resolves the server jar with its sha1 and Java version', async () => {
    const { vanilla } = createLoaders(fixtureFetch())
    expect(await vanilla.resolve('26.3')).toEqual({
      url: 'https://piston-data.mojang.com/v1/objects/bbb/server.jar',
      hash: { algorithm: 'sha1', value: JAR_SHA1 },
      javaMajor: 25,
      loaderVersion: null,
    })
  })

  test('old versions default to Java 8', async () => {
    const { vanilla } = createLoaders(fixtureFetch())
    expect((await vanilla.resolve('1.16.5')).javaMajor).toBe(8)
  })

  test('unknown versions give a readable error', async () => {
    const { vanilla } = createLoaders(fixtureFetch())
    await expect(vanilla.resolve('9.9')).rejects.toThrow("Minecraft 9.9 doesn't exist.")
  })

  test('finds the client jar for the web map, with its sha1', async () => {
    const mojang = new Mojang(fixtureFetch())
    expect(await mojang.clientJar('26.3')).toEqual({
      url: 'https://piston-data.mojang.com/v1/objects/e877b6a07acd633fb3bb475002175cec036e7b87/client.jar',
      hash: { algorithm: 'sha1', value: 'e877b6a07acd633fb3bb475002175cec036e7b87' },
    })
    await expect(mojang.clientJar('1.16.5')).rejects.toThrow(
      'Minecraft 1.16.5 has no client download.',
    )
  })

  test('caches the manifest', async () => {
    const calls: string[] = []
    const { vanilla } = createLoaders(fixtureFetch(calls))
    await vanilla.minecraftVersions()
    await vanilla.resolve('26.3')
    expect(calls.filter((c) => c.endsWith('version_manifest_v2.json'))).toHaveLength(1)
  })
})

describe('fabric', () => {
  test('resolves the latest stable loader and installer', async () => {
    const { fabric } = createLoaders(fixtureFetch())
    expect(await fabric.resolve('26.3')).toEqual({
      url: 'https://meta.fabricmc.net/v2/versions/loader/26.3/0.18.4/1.1.1/server/jar',
      hash: null,
      javaMajor: 25,
      loaderVersion: '0.18.4',
    })
  })

  test('pins a specific loader version', async () => {
    const { fabric } = createLoaders(fixtureFetch())
    await expect((await fabric.resolve('26.3', '0.18.3')).loaderVersion).toBe('0.18.3')
    await expect(fabric.resolve('26.3', '0.1.0')).rejects.toThrow(ProviderError)
  })

  test('filters snapshots from the game list', async () => {
    const { fabric } = createLoaders(fixtureFetch())
    expect((await fabric.minecraftVersions()).map((v) => v.id)).toEqual(['26.3'])
  })

  test('says when Fabric has no loader for a version', async () => {
    const { fabric } = createLoaders(fixtureFetch())
    await expect(fabric.resolve('1.99')).rejects.toThrow(
      "Fabric doesn't support Minecraft 1.99 yet.",
    )
  })
})

describe('paper', () => {
  test('lists versions newest first, release candidates only on request', async () => {
    const { paper } = createLoaders(fixtureFetch())
    expect((await paper.minecraftVersions()).map((v) => v.id)).toEqual([
      '26.3',
      '1.21.11',
      '1.21.4',
      '1.21',
    ])
    const all = await paper.minecraftVersions({ includeSnapshots: true })
    expect(all.slice(0, 2).map((v) => v.id)).toEqual(['26.3', '26.3-rc1'])
  })

  test('resolves the newest stable build with its sha256', async () => {
    const { paper } = createLoaders(fixtureFetch())
    // Build 11 is newer and stable but has no download, so it can't be picked.
    await expect(paper.resolve('26.3', '11')).rejects.toThrow('no download for build 11')
    const r = await paper.resolve('26.3')
    expect(r).toEqual({
      url: 'https://fill-data.papermc.io/v1/objects/aaaa/paper-26.3-10.jar',
      hash: { algorithm: 'sha256', value: 'a'.repeat(64) },
      javaMajor: 25,
      loaderVersion: '10',
    })
    expect((await paper.resolve('26.3', '12')).loaderVersion).toBe('12')
    expect((await paper.loaderVersions('26.3')).map((b) => [b.id, b.stable])).toEqual([
      ['12', false],
      ['11', true],
      ['10', true],
    ])
  })

  test('says plainly when a version has no builds', async () => {
    const { paper } = createLoaders(fixtureFetch())
    await expect(paper.resolve('1.99')).rejects.toThrow("Paper doesn't support Minecraft 1.99 yet.")
  })
})

describe('neoforge', () => {
  test('reads the Minecraft version from both numbering schemes', () => {
    expect(neoforgeMinecraft('26.3.0.119')).toBe('26.3')
    expect(neoforgeMinecraft('26.4.1.4-beta')).toBe('26.4.1')
    expect(neoforgeMinecraft('21.1.77')).toBe('1.21.1')
    expect(neoforgeMinecraft('21.0.167')).toBe('1.21')
    expect(neoforgeMinecraft('20.2.3-beta')).toBe('1.20.2')
    expect(neoforgeMinecraft('0.25w14craftmine.3-beta')).toBeNull()
  })

  test('lists Minecraft versions and builds newest first', async () => {
    const { neoforge } = createLoaders(fixtureFetch())
    expect((await neoforge.minecraftVersions()).map((v) => v.id)).toEqual([
      '26.4.1',
      '26.4',
      '26.3',
      '1.21.1',
      '1.21',
      '1.20.4',
      '1.20.2',
    ])
    expect(await neoforge.loaderVersions('26.4.1')).toEqual([
      { id: '26.4.1.4-beta', stable: false },
      { id: '26.4.1.3-beta', stable: false },
    ])
  })

  test('resolves the installer with its sha256 and how to run it', async () => {
    const { neoforge } = createLoaders(fixtureFetch())
    expect(await neoforge.resolve('26.3')).toEqual({
      url: 'https://maven.neoforged.net/releases/net/neoforged/neoforge/26.3.0.119/neoforge-26.3.0.119-installer.jar',
      hash: { algorithm: 'sha256', value: 'b'.repeat(64) },
      javaMajor: 25,
      loaderVersion: '26.3.0.119',
      install: {
        args: ['--install-server', '.'],
        keep: ['libraries'],
        launch: '@libraries/net/neoforged/neoforge/26.3.0.119/unix_args.txt',
      },
    })
    await expect(neoforge.resolve('26.3', '26.3.0.1')).rejects.toThrow('no build 26.3.0.1')
    await expect(neoforge.resolve('1.99')).rejects.toThrow(
      "NeoForge doesn't support Minecraft 1.99 yet.",
    )
  })
})

describe('quilt', () => {
  test('lists the game versions its meta knows, and every loader for them', async () => {
    const { quilt } = createLoaders(fixtureFetch())
    expect((await quilt.minecraftVersions()).map((v) => v.id)).toEqual(['26.3', '1.16.5'])
    expect(await quilt.loaderVersions('26.3')).toEqual([
      { id: '0.31.0-beta.9', stable: false },
      { id: '0.30.2', stable: true },
      { id: '0.30.1', stable: true },
    ])
    expect(await quilt.loaderVersions('26.4.1')).toEqual([])
  })

  test('resolves the installer with its checksum and how to run it', async () => {
    const { quilt } = createLoaders(fixtureFetch())
    expect(await quilt.resolve('26.3')).toEqual({
      url: 'https://maven.quiltmc.org/repository/release/org/quiltmc/quilt-installer/0.15.1/quilt-installer-0.15.1.jar',
      hash: {
        algorithm: 'sha256',
        value: '0a229138caa1b87fd8f5622038410696f98bb85871a279640e7002404c4d0dc2',
      },
      javaMajor: 25,
      loaderVersion: '0.30.2',
      install: {
        args: ['install', 'server', '26.3', '0.30.2', '--download-server', '--install-dir=.'],
        keep: ['libraries', 'quilt-server-launch.jar', 'server.jar'],
        launch: '-jar quilt-server-launch.jar',
      },
    })
    expect((await quilt.resolve('26.3', '0.31.0-beta.9')).loaderVersion).toBe('0.31.0-beta.9')
    await expect(quilt.resolve('26.3', '9.9.9')).rejects.toThrow('no loader 9.9.9')
    await expect(quilt.resolve('26.4.1')).rejects.toThrow(
      "Quilt doesn't support Minecraft 26.4.1 yet.",
    )
  })
})

describe('purpur', () => {
  test('lists versions newest first', async () => {
    const { purpur } = createLoaders(fixtureFetch())
    expect((await purpur.minecraftVersions()).map((v) => v.id)).toEqual([
      '26.3',
      '26.2',
      '26.1.2',
      '1.21.11',
      '1.21.10',
    ])
  })

  test('resolves the latest build with its md5', async () => {
    const { purpur } = createLoaders(fixtureFetch())
    expect(await purpur.resolve('26.3')).toEqual({
      url: 'https://api.purpurmc.org/v2/purpur/26.3/2662/download',
      hash: { algorithm: 'md5', value: 'ac6615584dee8a92947ae2e5c927c2d1' },
      javaMajor: 25,
      loaderVersion: '2662',
    })
    expect((await purpur.loaderVersions('26.3')).map((b) => b.id)).toEqual(['2662', '2661', '2660'])
  })

  test('refuses failed and unknown builds', async () => {
    const { purpur } = createLoaders(fixtureFetch())
    await expect(purpur.resolve('26.3', '2661')).rejects.toThrow('failed to build')
    await expect(purpur.resolve('26.3', '9')).rejects.toThrow('Purpur has no build 9')
    await expect(purpur.resolve('1.99')).rejects.toThrow(
      "Purpur doesn't support Minecraft 1.99 yet.",
    )
  })
})

describe('downloadVerified', () => {
  const url = 'https://piston-data.mojang.com/v1/objects/bbb/server.jar'

  test('checks an md5 where that is all a source publishes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ft-'))
    const md5 = new Bun.CryptoHasher('md5').update(JAR).digest('hex')
    const out = await downloadVerified(fixtureFetch(), url, join(dir, 'a.jar'), {
      algorithm: 'md5',
      value: md5,
    })
    expect(out.bytes).toBe(JAR.length)
    await expect(
      downloadVerified(fixtureFetch(), url, join(dir, 'b.jar'), {
        algorithm: 'md5',
        value: '0'.repeat(32),
      }),
    ).rejects.toThrow("didn't match")
  })

  test('accepts a matching sha1 and returns the sha256', async () => {
    const dest = join(await mkdtemp(join(tmpdir(), 'ft-')), 'server.jar')
    const out = await downloadVerified(fixtureFetch(), url, dest, {
      algorithm: 'sha1',
      value: JAR_SHA1,
    })
    expect(out).toEqual({
      sha256: new Bun.CryptoHasher('sha256').update(JAR).digest('hex'),
      bytes: 9,
    })
    expect(await Bun.file(dest).text()).toBe(JAR)
  })

  test('rejects and deletes a file that fails its checksum', async () => {
    const dest = join(await mkdtemp(join(tmpdir(), 'ft-')), 'server.jar')
    await expect(
      downloadVerified(fixtureFetch(), url, dest, { algorithm: 'sha1', value: '0'.repeat(40) }),
    ).rejects.toThrow("didn't match its published checksum")
    await Bun.sleep(20)
    expect(await exists(dest)).toBe(false)
  })

  test('reports HTTP failures', async () => {
    const dest = join(await mkdtemp(join(tmpdir(), 'ft-')), 'x')
    await expect(
      downloadVerified(fixtureFetch(), 'https://example.com/x', dest, null),
    ).rejects.toThrow('(404)')
  })
})
