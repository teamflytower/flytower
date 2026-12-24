import { describe, expect, it } from 'bun:test'
import type { SubEvent } from '@flytower/protocol'
import {
  FREEZE_QUIET_MS,
  LagWatcher,
  duration,
  freezeCause,
  lagCause,
  worldName,
} from '../server/metrics/lag'
import { LAG_DEFAULTS, LagAlertsInput, lagAlertsOf, type LagAlerts } from '../shared/lag-alerts'
import type { NotifyEvent } from '../server/notify/types'

type Summary = Extract<SubEvent<'probe.follow'>, { type: 'summary' }>
type Spike = Extract<SubEvent<'probe.follow'>, { type: 'spike' }>

const window = (p95: number, extra: Partial<Summary['windows']['1m']> = {}) => ({
  ticks: 1200,
  tps: 20,
  mean: p95 / 2,
  min: 1,
  median: p95 / 3,
  p95,
  p99: p95 * 1.5,
  max: p95 * 2,
  ...extra,
})

function summary(p95: number, uptime: number, more: Partial<Summary> = {}): Summary {
  return {
    type: 'summary',
    probe: '1.0.0',
    uptime,
    hooks: { server: 'ok', world: 'ok', gc: 'ok' },
    windows: { '10s': window(p95, { ticks: 200 }), '1m': window(p95), '5m': window(p95) },
    worlds: [
      { name: 'minecraft:overworld', '1m': window(p95 / 4) },
      { name: 'minecraft:the_nether', '1m': window(p95 * 0.9) },
    ],
    heap: { usedMb: 1000, maxMb: 4000 },
    gc: { pauses: 0, pauseMs: 0 },
    ...more,
  }
}

const spike = (ms: number, more: Partial<Spike> = {}): Spike => ({
  type: 'spike',
  ms,
  gcMs: 0,
  ago: 0,
  ...more,
})

function setup(settings: LagAlerts | null = LAG_DEFAULTS) {
  let now = 1_000_000
  const sent: { how: 'notify' | 'resolve'; e: NotifyEvent }[] = []
  const audited: { action: string; detail: object }[] = []
  let current = settings
  const lag = new LagWatcher({
    notify: {
      notify: (e) => sent.push({ how: 'notify', e }),
      resolve: (e) => sent.push({ how: 'resolve', e }),
    },
    settings: () => current,
    audit: (action, _server, detail) => audited.push({ action, detail }),
    now: () => now,
  })
  let uptime = 300
  /** One summary, ten seconds after the last. */
  const tick = (p95: number, more: Partial<Summary> = {}) => {
    now += 10_000
    uptime += 10
    lag.take('survival', summary(p95, uptime, more))
  }
  return {
    lag,
    sent,
    audited,
    tick,
    advance: (ms: number) => (now += ms),
    set: (s: LagAlerts | null) => (current = s),
    restart: () => (uptime = 0),
  }
}

describe('lag alerts', () => {
  it('says a server is lagging after half a minute over, and smooth after a minute under', () => {
    const { sent, audited, tick } = setup()
    tick(80)
    tick(80)
    expect(sent).toHaveLength(0)
    tick(80)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      how: 'notify',
      e: {
        kind: 'server.lagging',
        server: 'survival',
        severity: 'warning',
        link: '/?metrics=survival',
      },
    })
    expect(sent[0]!.e.detail).toContain('1 in 20 ticks took over 80 ms')
    expect(sent[0]!.e.detail).toContain('The slowest world is the Nether.')
    expect(audited).toEqual([
      { action: 'server.lagging', detail: { p95: 80, tps: 20, tickMs: 50 } },
    ])
    tick(90) // still lagging: no second message
    for (let i = 0; i < 5; i++) tick(20)
    expect(sent).toHaveLength(1)
    tick(20)
    expect(sent[1]).toMatchObject({ how: 'resolve', e: { kind: 'server.lagging', severity: 'ok' } })
  })

  it('closes a bout left open from before a restart, once per smooth run', () => {
    // A fresh watcher knows nothing of the open bout; the notifier ignores an all-clear for none.
    const { sent, tick, lag } = setup()
    for (let i = 0; i < 12; i++) tick(20)
    expect(sent.map((s) => s.how)).toEqual(['resolve'])
    lag.clear('survival', 'Tick timing was turned off.')
    expect(sent[1]).toMatchObject({ how: 'resolve', e: { detail: 'Tick timing was turned off.' } })
  })

  it('ignores start-up, and a single bad summary', () => {
    const { sent, tick, restart } = setup()
    restart()
    for (let i = 0; i < 10; i++) tick(200) // the first 100 s after a start
    expect(sent).toHaveLength(0)
    tick(200)
    tick(20)
    tick(200)
    tick(200)
    expect(sent).toHaveLength(0)
  })

  it('uses each server’s own threshold, and stays quiet when turned off', () => {
    const { sent, tick, set } = setup({ on: true, tickMs: 100, spikeMs: 1000 })
    for (let i = 0; i < 4; i++) tick(80)
    expect(sent).toHaveLength(0)
    for (let i = 0; i < 3; i++) tick(150)
    expect(sent).toHaveLength(1)
    set({ on: false, tickMs: 100, spikeMs: 1000 })
    tick(150)
    // Turned off mid-bout: the all-clear closes it.
    expect(sent[1]).toMatchObject({ how: 'resolve', e: { detail: 'Lag alerts were turned off.' } })
    for (let i = 0; i < 5; i++) tick(150)
    expect(sent).toHaveLength(2)
  })

  it('tells of a freeze once in a while, with its likely cause', () => {
    const { lag, sent, audited, tick, advance } = setup()
    tick(10)
    lag.take('survival', spike(900)) // under the default second
    expect(sent).toHaveLength(0)
    lag.take('survival', spike(2400, { gcMs: 2000 }))
    expect(sent[0]).toMatchObject({
      how: 'notify',
      e: {
        kind: 'server.lag_spike',
        title: 'Server froze for 2.4 s',
        detail: 'One tick took 2.4 s. Garbage collection paused the game for 2.0 s.',
      },
    })
    expect(audited[0]).toEqual({ action: 'server.lag_spike', detail: { ms: 2400, gcMs: 2000 } })
    lag.take('survival', spike(3000))
    expect(sent).toHaveLength(1)
    advance(FREEZE_QUIET_MS)
    tick(10)
    lag.take('survival', spike(3000, { world: 'minecraft:the_end', worldMs: 2900 }))
    expect(sent[1]!.e.detail).toBe('One tick took 3.0 s. Most of it was the End (2.9 s).')
  })

  it('ignores freezes at start-up or with no recent summary', () => {
    const { lag, sent, tick, advance, restart } = setup()
    lag.take('survival', spike(5000)) // no summary yet
    restart()
    tick(10)
    lag.take('survival', spike(5000)) // 10 s after a start
    tick(10)
    advance(60_000)
    lag.take('survival', spike(5000)) // probe has gone quiet
    expect(sent).toHaveLength(0)
  })

  it('names causes in plain words', () => {
    expect(worldName('minecraft:overworld')).toBe('the Overworld')
    expect(worldName('mymod:mining')).toBe('mymod:mining')
    expect(duration(850.4)).toBe('850 ms')
    expect(duration(1449)).toBe('1.4 s')
    expect(duration(12_500)).toBe('13 s')
    expect(freezeCause(spike(1000))).toBe('The cause is unknown.')
    expect(freezeCause(spike(1000, { world: 'minecraft:overworld', worldMs: 100 }))).toContain(
      'outside the worlds',
    )
    const gcHeavy = summary(80, 300, { gc: { pauses: 4, pauseMs: 3000 } })
    expect(lagCause(gcHeavy)).toBe(
      'Garbage collection is taking much of the time, with the heap 25% full.',
    )
    const outside = summary(80, 300, { worlds: [{ name: 'minecraft:overworld', '1m': window(5) }] })
    expect(lagCause(outside)).toContain('outside the worlds')
    expect(lagCause(summary(80, 300, { worlds: [] }))).toBe('')
  })

  it('keeps settings within sense', () => {
    expect(lagAlertsOf(null)).toEqual({ on: true, tickMs: 50, spikeMs: 1000 })
    expect(lagAlertsOf({ on: false })).toEqual({ on: false, tickMs: 50, spikeMs: 1000 })
    expect(LagAlertsInput.safeParse({ on: true, tickMs: 50, spikeMs: 50 }).success).toBe(false)
    expect(LagAlertsInput.safeParse({ on: true, tickMs: 50, spikeMs: 1000, x: 1 }).success).toBe(
      false,
    )
  })
})
