import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'bun:test'
import { compareVersions, detect } from '../server/imports/detect'
import { levelDat } from './helpers/level-dat'

function make(files: Record<string, string | Uint8Array>) {
  const base = mkdtempSync(join(tmpdir(), 'ft-detect-'))
  for (const [path, body] of Object.entries(files)) {
    const p = join(base, path)
    mkdirSync(path.endsWith('/') ? p : dirname(p), { recursive: true })
    if (!path.endsWith('/')) writeFileSync(p, body)
  }
  return base
}

describe('detect', () => {
  it('finds a Fabric server inside a wrapper folder', async () => {
    const base = make({
      'my-server/server.properties': 'level-name=smp\nmotd=hi\n',
      'my-server/smp/level.dat': levelDat('26.3'),
      'my-server/mods/lithium.jar': 'x',
      'my-server/libraries/net/fabricmc/fabric-loader/0.18.9/x.jar': 'x',
      'my-server/libraries/net/fabricmc/fabric-loader/0.18.10/x.jar': 'x',
      'my-server/.fabric/': '',
      '__MACOSX/junk': 'x',
    })
    const d = await detect(base)
    expect(d).toMatchObject({
      root: join(base, 'my-server'),
      kind: 'server',
      loader: 'fabric',
      loaderVersion: '0.18.10',
      mcVersion: '26.3',
      levelName: 'smp',
      worldFound: true,
      hasMods: true,
      unsupported: null,
      warnings: [],
    })
  })

  it('reads a vanilla version from versions/ when there is no world', async () => {
    const d = await detect(
      make({
        'server.properties': '',
        'server.jar': 'x',
        'versions/1.21.4/server-1.21.4.jar': 'x',
      }),
    )
    expect(d).toMatchObject({
      kind: 'server',
      loader: 'vanilla',
      mcVersion: '1.21.4',
      worldFound: false,
    })
    expect(d.warnings[0]).toContain('No world found')
  })

  it('treats a singleplayer save as a world', async () => {
    const d = await detect(
      make({ 'My World/level.dat': levelDat('26.2'), 'My World/region/r.0.0.mca': 'x' }),
    )
    expect(d).toMatchObject({ kind: 'world', mcVersion: '26.2', worldFound: true })
    expect(d.root.endsWith('My World')).toBe(true)
  })

  it('runs Paper and the Bukkit family on Paper', async () => {
    const paper = await detect(
      make({ 'server.properties': '', 'config/paper-global.yml': '', 'plugins/': '' }),
    )
    expect(paper).toMatchObject({ loader: 'paper', unsupported: null })
    expect(paper.warnings.some((w) => w.includes('Spigot'))).toBe(false)
    const spigot = await detect(make({ 'server.properties': '', 'spigot.yml': '' }))
    expect(spigot.loader).toBe('paper')
    expect(spigot.warnings.some((w) => w.includes('Spigot'))).toBe(true)
  })

  it('runs Purpur as itself', async () => {
    const purpur = await detect(
      make({ 'server.properties': '', 'purpur.yml': '', 'config/paper-global.yml': '' }),
    )
    expect(purpur).toMatchObject({ loader: 'purpur', unsupported: null })
    expect(purpur.warnings.some((w) => w.includes('Spigot'))).toBe(false)
  })

  it('finds NeoForge and its Minecraft version from the build', async () => {
    const d = await detect(
      make({
        'server.properties': '',
        'run.sh': 'x',
        'mods/a.jar': 'x',
        'libraries/net/neoforged/neoforge/26.3.1.4-beta/unix_args.txt': '',
        'libraries/net/neoforged/neoforge/26.3.1.12/unix_args.txt': '',
        'libraries/net/minecraftforge/eventbus/1/x.jar': '',
      }),
    )
    expect(d).toMatchObject({
      loader: 'neoforge',
      loaderVersion: '26.3.1.12',
      mcVersion: '26.3.1',
      unsupported: null,
      warnings: [expect.stringContaining('No world found')],
    })
  })

  it('finds Quilt, though it carries Fabric libraries too', async () => {
    const d = await detect(
      make({
        'server.properties': '',
        'quilt-server-launch.jar': 'x',
        'server.jar': 'x',
        'libraries/org/quiltmc/quilt-loader/0.30.2/x.jar': '',
        'libraries/net/fabricmc/intermediary/26.3/x.jar': '',
        'world/level.dat': levelDat('26.3'),
      }),
    )
    expect(d).toMatchObject({ loader: 'quilt', loaderVersion: '0.30.2', mcVersion: '26.3' })
  })

  it('recognises Forge, which it cannot run', async () => {
    const d = await detect(
      make({ 'server.properties': '', 'libraries/net/minecraftforge/forge/1/x.jar': '' }),
    )
    expect(d.unsupported).toBe('Forge')
  })

  it('warns about mods without a loader', async () => {
    const d = await detect(make({ 'server.properties': '', 'mods/a.jar': 'x' }))
    expect(d.warnings.some((w) => w.includes('no sign of a mod loader'))).toBe(true)
  })

  it('compares versions numerically', () => {
    expect(compareVersions('0.18.10', '0.18.9')).toBeGreaterThan(0)
    expect(compareVersions('1.21', '1.21.1')).toBeLessThan(0)
  })
})
