import { describe, expect, it } from 'bun:test'
import type { SubEvent } from '@flytower/protocol'
import { ProbeWatcher, type OpenProbe } from '../server/metrics/probe'
import { probeFits } from '../shared/probe'

const W = { ticks: 1200, tps: 20, mean: 0.42, min: 0.1, median: 0.27, p95: 0.85, p99: 1.83, max: 9 }
const summary: SubEvent<'probe.follow'> = {
  type: 'summary',
  probe: '1.0.0',
  uptime: 70,
  hooks: { server: 'ok', world: 'ok', gc: 'ok' },
  windows: { '10s': W, '1m': W, '5m': W },
  worlds: [{ name: 'minecraft:overworld', '1m': W }],
  heap: { usedMb: 300, maxMb: 2048 },
  gc: { pauses: 1, pauseMs: 12 },
}

describe('flytower-probe', () => {
  it('fits Minecraft 26.1 and later on Java 25', () => {
    expect(probeFits('26.1', 25)).toBe(true)
    expect(probeFits('26.3', 25)).toBe(true)
    expect(probeFits('26.4-snapshot-10', 25)).toBe(true)
    expect(probeFits('27.1', 26)).toBe(true)
    expect(probeFits('26.0', 25)).toBe(false)
    expect(probeFits('1.21.11', 21)).toBe(false)
    expect(probeFits('26.3', 21)).toBe(false)
  })

  it('follows each server once, keeps what its probe says, and lets go', async () => {
    let now = 1_000_000
    const opened: string[] = []
    const closed: string[] = []
    const send = new Map<string, (e: SubEvent<'probe.follow'>) => void>()
    const open: OpenProbe = async (server, h) => {
      opened.push(server)
      send.set(server, h.onEvent)
      return { close: () => closed.push(server) }
    }
    const probes = new ProbeWatcher(open, () => now)
    probes.watch(['survival', 'lobby'])
    probes.watch(['survival', 'lobby'])
    await Promise.resolve()
    expect(opened).toEqual(['survival', 'lobby'])

    send.get('survival')!(summary)
    send.get('survival')!({ type: 'spike', ms: 250, gcMs: 200, ago: 500 })
    expect(probes.fresh('survival')?.windows['1m'].mean).toBe(0.42)
    expect(probes.state('survival')?.spikes).toEqual([{ at: now - 500, ms: 250, gcMs: 200 }])
    send.get('survival')!({
      type: 'spike',
      ms: 900,
      gcMs: 0,
      ago: 0,
      world: 'minecraft:the_nether',
      worldMs: 850,
    })
    expect(probes.state('survival')?.spikes.at(-1)).toMatchObject({ world: 'minecraft:the_nether' })
    expect(probes.fresh('lobby')).toBeNull()
    // Pauses add up between samples, then start again.
    send.get('survival')!(summary)
    expect(probes.takeGc('survival')).toEqual({ pauses: 2, ms: 24 })
    expect(probes.takeGc('survival')).toEqual({ pauses: 0, ms: 0 })

    now += 31_000
    expect(probes.fresh('survival')).toBeNull()

    probes.watch(['survival'])
    await Promise.resolve()
    expect(closed).toEqual(['lobby'])
  })

  it('says when a probe starts reporting, restarts or changes its hooks', async () => {
    let now = 1_000_000
    let send: (e: SubEvent<'probe.follow'>) => void = () => {}
    const probes = new ProbeWatcher(
      async (_server, h) => {
        send = h.onEvent
        return { close() {} }
      },
      () => now,
    )
    const changed: string[] = []
    const stop = probes.onChange((server) => changed.push(server))
    probes.watch(['survival'])
    await Promise.resolve()

    send(summary)
    now += 10_000
    send({ ...summary, uptime: 80 })
    expect(changed).toEqual(['survival'])
    send({ ...summary, uptime: 90, hooks: { ...summary.hooks, proxy: 'ok' } })
    expect(changed).toHaveLength(2)
    send({ ...summary, uptime: 3, hooks: { ...summary.hooks, proxy: 'ok' } }) // restarted
    expect(changed).toHaveLength(3)
    now += 60_000
    send({ ...summary, uptime: 70, hooks: { ...summary.hooks, proxy: 'ok' } }) // after a gap
    expect(changed).toHaveLength(4)
    stop()
    send({ ...summary, uptime: 1 })
    expect(changed).toHaveLength(4)
  })

  it('says after each report, for the live figures, but not for a profile step', async () => {
    let send: (e: SubEvent<'probe.follow'>) => void = () => {}
    const probes = new ProbeWatcher(async (_server, h) => {
      send = h.onEvent
      return { close() {} }
    })
    const reports: string[] = []
    probes.onUpdate((server) => reports.push(server))
    probes.watch(['survival'])
    await Promise.resolve()
    send(summary)
    send({ type: 'spike', ms: 140, gcMs: 0, ago: 5 })
    send({ type: 'profile', id: 'abc12345', state: 'recording' })
    expect(reports).toEqual(['survival', 'survival'])
  })

  it("an old stream's end doesn't forget a newer one", async () => {
    const ends: (() => void)[] = []
    let opened = 0
    const probes = new ProbeWatcher(async (_server, h) => {
      opened++
      ends.push(h.onEnd)
      return { close() {} }
    })
    probes.watch(['survival'])
    await Promise.resolve()
    probes.watch([])
    probes.watch(['survival'])
    await Promise.resolve()
    ends[0]!() // the first stream ends late
    probes.watch(['survival'])
    await Promise.resolve()
    expect(opened).toBe(2)
  })

  it('tries again when the agent offers no subscription', async () => {
    let offered = false
    let opens = 0
    const probes = new ProbeWatcher(async () => {
      opens++
      return offered ? { close() {} } : null
    })
    probes.watch(['survival'])
    await new Promise((r) => setTimeout(r, 0))
    offered = true
    probes.watch(['survival'])
    await new Promise((r) => setTimeout(r, 0))
    probes.watch(['survival'])
    expect(opens).toBe(2)
  })
})
