import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentError } from '@flytower/protocol'
import { Profiles } from '../server/profiles'
import {
  KEEP_PROFILES,
  newProfileId,
  probeCanProfile,
  PROFILES_DIR,
  type ProfileEntry,
} from '../shared/profiles'

/** A summary as the probe writes it, small. */
function sampleReport(id: string) {
  return {
    version: 1,
    id,
    startedAt: 1_766_000_000_000,
    seconds: 60,
    samples: 3,
    truncated: 0,
    intervalMs: 10,
    java: '25.0.1',
    serverThread: 'Server thread',
    trees: {
      all: { frame: [-1, 0, 1], parent: [-1, 0, 1], total: [3, 3, 2], self: [0, 1, 2] },
      slow: { frame: [-1], parent: [-1], total: [0], self: [0] },
    },
    methods: [{ frame: 1, self: 2, total: 2 }],
    frames: [
      { name: 'Server thread', source: 0 },
      { name: 'net.minecraft.server.MinecraftServer.tickServer', source: 1 },
    ],
    sources: [
      { name: 'Threads', kind: 'thread', file: '', self: 0, total: 3 },
      { name: 'Minecraft', kind: 'game', file: '', self: 3, total: 3 },
    ],
    threads: [{ name: 'Server thread', samples: 3 }],
    ticks: {
      count: 1200,
      slow: 2,
      slowMs: 50,
      tps: 20,
      mean: 4.2,
      median: 3.9,
      p95: 9,
      max: 80,
      perSecond: [{ count: 20, mean: 4.2, max: 80 }],
    },
    gc: {
      count: 1,
      pauseMs: 12,
      longestMs: 12,
      collectors: [{ name: 'G1New', count: 1, pauseMs: 12 }],
    },
    allocation: [{ class: 'byte[]', mb: 120 }],
    locks: [],
  }
}

describe('profiles', () => {
  let root: string
  let calls: { verb: string; params: unknown }[]
  let published: ProfileEntry[][]
  let live: string | null
  let refuse: boolean
  let profiles: Profiles
  let now: number

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'profiles-'))
    await mkdir(join(root, 'survival'))
    calls = []
    published = []
    live = '1.1.1'
    refuse = false
    now = 1_766_000_000_000
    profiles = new Profiles({
      serverDir: (name) => join(root, name),
      agent: async (verb, params) => {
        calls.push({ verb, params })
        if (refuse) throw new AgentError('not_found', "survival's probe isn't running")
        return {}
      },
      probeVersion: () => live,
      publish: (_server, entries) => published.push(entries),
      now: () => now,
    })
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  const save = async (id: string, report: unknown = sampleReport(id)) => {
    await mkdir(join(root, 'survival', PROFILES_DIR), { recursive: true })
    await writeFile(join(root, 'survival', PROFILES_DIR, `${id}.json`), JSON.stringify(report))
    await writeFile(join(root, 'survival', PROFILES_DIR, `${id}.jfr`), 'FLR\0')
  }

  it('knows which probes can record', () => {
    for (const v of ['dev', '1.1.1', '1.1.3', '1.2.0', '2.0.0', '1.1.1-beta.1']) {
      expect(probeCanProfile(v)).toBe(true)
    }
    for (const v of ['1.0.0', '1.1.0', '1.0.9', '0.9.0', 'odd'])
      expect(probeCanProfile(v)).toBe(false)
  })

  it('makes ids that sort by time and suit a file name', () => {
    const a = newProfileId(1_766_000_000_000)
    const b = newProfileId(1_766_000_000_001)
    expect(a).toMatch(/^[a-z0-9]{14}$/)
    expect(a < b).toBe(true)
  })

  it('starts, follows the probe, and lists the saved recording', async () => {
    const entry = await profiles.start('survival', 60)
    expect(calls).toEqual([
      { verb: 'profile.start', params: { server: 'survival', id: entry.id, seconds: 60 } },
    ])
    expect((await profiles.list('survival'))[0]).toMatchObject({ id: entry.id, state: 'starting' })
    await expect(profiles.start('survival', 60)).rejects.toThrow('Already recording.')

    profiles.take('survival', { type: 'profile', id: entry.id, state: 'recording' })
    await profiles.stop('survival', entry.id)
    expect(calls[1]).toEqual({ verb: 'profile.stop', params: { server: 'survival', id: entry.id } })
    profiles.take('survival', { type: 'profile', id: entry.id, state: 'saving' })
    expect((await profiles.list('survival'))[0]!.state).toBe('saving')

    await save(entry.id)
    profiles.take('survival', { type: 'profile', id: entry.id, state: 'done' })
    await Bun.sleep(20)
    const listed = await profiles.list('survival')
    expect(listed).toEqual([
      { id: entry.id, state: 'ready', startedAt: now, seconds: null, error: null, bytes: 4 },
    ])
    expect(published.at(-1)).toEqual(listed)
    expect((await profiles.report('survival', entry.id)).ticks.slow).toBe(2)
  })

  it("refuses when the probe isn't running, and keeps the failure to show", async () => {
    live = null
    await expect(profiles.start('survival', 60)).rejects.toThrow("Tick timing isn't running")
    live = '1.0.0'
    await expect(profiles.start('survival', 60)).rejects.toThrow('Restart the server to record.')
    expect(calls).toEqual([])
    live = '1.1.1'
    refuse = true
    await expect(profiles.start('survival', 60)).rejects.toThrow("Couldn't reach")
    const [failed] = await profiles.list('survival')
    expect(failed).toMatchObject({ state: 'failed', error: "survival's probe isn't running" })
    await profiles.remove('survival', failed!.id)
    expect(await profiles.list('survival')).toEqual([])
  })

  it('passes on what a recording has seen so far, only while it records', async () => {
    const entry = await profiles.start('survival', 60)
    const so = {
      seconds: 4,
      samples: 380,
      ticks: { count: 80, meanMs: 12.5, maxMs: 61.2, slow: 1, recentMs: 11.1, recentMaxMs: 20.3 },
      sources: [{ name: 'Lithium', kind: 'mod', stack: 42.1, self: 3.5 }],
    }
    profiles.take('survival', { type: 'profileLive', id: entry.id, ...so })
    expect((await profiles.list('survival'))[0]!.live).toBeUndefined()
    profiles.take('survival', { type: 'profile', id: entry.id, state: 'recording' })
    profiles.take('survival', { type: 'profileLive', id: entry.id, ...so })
    expect((await profiles.list('survival'))[0]!.live).toEqual(so)
    await Bun.sleep(20)
    expect(published.at(-1)?.[0]?.live).toEqual(so)
    profiles.take('survival', { type: 'profile', id: entry.id, state: 'saving' })
    expect((await profiles.list('survival'))[0]!.live).toBeNull()
  })

  it('shows what the probe says went wrong', async () => {
    const entry = await profiles.start('survival', 60)
    profiles.take('survival', {
      type: 'profile',
      id: entry.id,
      state: 'failed',
      error: 'Already recording.',
    })
    expect((await profiles.list('survival'))[0]).toMatchObject({
      state: 'failed',
      error: 'Already recording.',
    })
  })

  it('keeps only the newest recordings', async () => {
    const ids = Array.from({ length: KEEP_PROFILES + 2 }, (_, i) => newProfileId(now + i))
    for (const id of ids) await save(id)
    const entry = await profiles.start('survival', 30)
    await save(entry.id)
    profiles.take('survival', { type: 'profile', id: entry.id, state: 'done' })
    await Bun.sleep(50)
    const listed = await profiles.list('survival')
    expect(listed).toHaveLength(KEEP_PROFILES)
    expect(listed.map((e) => e.id)).not.toContain(ids[0])
  })

  it("won't show a summary the probe could have tampered with", async () => {
    const id = newProfileId(now)
    const bad = sampleReport(id)
    bad.trees.all.parent = [-1, 2, 0]
    await save(id, bad)
    await expect(profiles.report('survival', id)).rejects.toThrow("isn't one Flytower can show")
    const other = newProfileId(now + 1)
    await save(other, sampleReport('someoneelse1'))
    await expect(profiles.report('survival', other)).rejects.toThrow("isn't one Flytower can show")
    await expect(profiles.report('survival', '../../etc/passwd')).rejects.toThrow('No such')

    // A link the server planted is never followed.
    const linked = newProfileId(now + 2)
    await symlink('/etc/passwd', join(root, 'survival', PROFILES_DIR, `${linked}.json`))
    await expect(profiles.report('survival', linked)).rejects.toThrow('No such')
  })
})
