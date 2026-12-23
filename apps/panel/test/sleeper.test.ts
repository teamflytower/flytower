import { describe, expect, it } from 'bun:test'
import { Sleeper, type SleepServer } from '../server/sleep/sleeper'
import type { ServiceState } from '../server/jobs/status'

/** A sleeper with fake servers, a fake clock and timers that run only when told. */
function harness(servers: SleepServer[]) {
  const states: Record<string, ServiceState> = {}
  const players: Record<string, number | null> = {}
  const wakeable = new Set(servers.map((s) => s.name))
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = []
  const calls: string[] = []
  const audit: string[] = []
  let changed = 0
  const sleeper = new Sleeper({
    servers: () => servers,
    wakeable: (n) => wakeable.has(n),
    status: async (n) => states[n],
    players: async (n) => (n in players ? (players[n] ?? null) : 0),
    stop: async (n) => {
      calls.push(`stop ${n}`)
      states[n] = 'inactive'
    },
    start: async (n) => {
      calls.push(`start ${n}`)
      states[n] = 'activating'
    },
    setAsleep: (n, since) => {
      servers.find((s) => s.name === n)!.asleepSince = since
    },
    changed: () => changed++,
    audit: (n, action) => audit.push(`${action} ${n}`),
    now: () => 1_000,
    setTimer: (fn, ms) => {
      const t = { fn, ms, cleared: false }
      timers.push(t)
      return t
    },
    clearTimer: (t) => ((t as (typeof timers)[number]).cleared = true),
  })
  const live = () => timers.filter((t) => !t.cleared)
  const runTimers = async () => {
    for (const t of live()) {
      t.cleared = true
      t.fn()
    }
    await Bun.sleep(0)
  }
  return {
    sleeper,
    states,
    players,
    wakeable,
    calls,
    audit,
    live,
    runTimers,
    changes: () => changed,
  }
}

const settle = () => Bun.sleep(0)

describe('Sleeper', () => {
  it('sleeps once the last player has been gone long enough, and wakes on a join', async () => {
    const servers: SleepServer[] = [{ name: 'survival', sleepAfter: 15, asleepSince: null }]
    const h = harness(servers)
    h.states.survival = 'active'
    h.players.survival = 1
    h.sleeper.observe('survival', { kind: 'ready' })
    await settle()
    expect(h.live()).toHaveLength(0) // someone's on

    h.players.survival = 0
    h.sleeper.observe('survival', { kind: 'left', player: 'Steve' })
    await settle()
    expect(h.live().map((t) => t.ms)).toEqual([15 * 60_000])
    expect(h.sleeper.countdowns()).toEqual({ survival: 1_000 + 15 * 60_000 })

    await h.runTimers()
    expect(h.calls).toEqual(['stop survival'])
    expect(servers[0]!.asleepSince).toEqual(new Date(1_000))
    expect(h.sleeper.asleep()).toEqual(['survival'])
    expect(h.audit).toEqual(['server.slept survival'])

    // systemd says it's down, then a player tries to join.
    h.sleeper.statuses({ survival: 'inactive' })
    await h.sleeper.wake('survival')
    expect(h.calls).toEqual(['stop survival', 'start survival'])
    expect(h.audit).toEqual(['server.slept survival', 'server.woke survival'])
    // Still marked asleep until systemd says it's coming up.
    expect(servers[0]!.asleepSince).not.toBeNull()
    h.sleeper.statuses({ survival: 'activating' })
    expect(servers[0]!.asleepSince).toBeNull()
  })

  it('stops counting when someone joins or it stops', async () => {
    const h = harness([{ name: 'survival', sleepAfter: 5, asleepSince: null }])
    h.states.survival = 'active'
    h.sleeper.observe('survival', { kind: 'ready' })
    await settle()
    expect(h.live()).toHaveLength(1)
    h.sleeper.observe('survival', { kind: 'joined', player: 'Alex' })
    expect(h.live()).toHaveLength(0)
    h.sleeper.observe('survival', { kind: 'left', player: 'Alex' })
    await settle()
    expect(h.live()).toHaveLength(1)
    h.sleeper.observe('survival', { kind: 'stopping' })
    expect(h.live()).toHaveLength(0)
  })

  it("doesn't sleep a server nobody could wake, or one whose players can't be counted", async () => {
    const h = harness([
      { name: 'lobby', sleepAfter: 5, asleepSince: null },
      { name: 'quiet', sleepAfter: 5, asleepSince: null },
      { name: 'off', sleepAfter: null, asleepSince: null },
    ])
    h.wakeable.delete('lobby')
    Object.assign(h.states, { lobby: 'active', quiet: 'active', off: 'active' })
    h.players.quiet = null
    for (const n of ['lobby', 'quiet', 'off']) await h.sleeper.check(n)
    expect(h.live()).toHaveLength(0)
  })

  it('stays awake if someone joined while the timer ran out', async () => {
    const servers: SleepServer[] = [{ name: 'survival', sleepAfter: 5, asleepSince: null }]
    const h = harness(servers)
    h.states.survival = 'active'
    await h.sleeper.check('survival')
    h.players.survival = 2 // the join line hadn't been read yet
    await h.runTimers()
    expect(h.calls).toEqual([])
    expect(servers[0]!.asleepSince).toBeNull()
  })

  it("doesn't wake a server that was stopped by hand", async () => {
    const h = harness([{ name: 'survival', sleepAfter: 5, asleepSince: null }])
    h.states.survival = 'inactive'
    await h.sleeper.wake('survival')
    expect(h.calls).toEqual([])
  })

  it('takes a server started by hand while asleep as awake', async () => {
    const servers = [{ name: 'survival', sleepAfter: 5, asleepSince: new Date(0) }]
    const h = harness(servers)
    h.states.survival = 'inactive'
    await h.sleeper.boot()
    h.sleeper.statuses({ survival: 'active' })
    expect(servers[0]!.asleepSince).toBeNull()
    expect(h.changes()).toBe(1)
  })

  it('on boot, wakes the record of a server started while the panel was away', async () => {
    const servers = [{ name: 'survival', sleepAfter: 5, asleepSince: new Date(0) }]
    const h = harness(servers)
    h.states.survival = 'active'
    h.players.survival = 3
    await h.sleeper.boot()
    expect(servers[0]!.asleepSince).toBeNull()
    expect(h.live()).toHaveLength(0)
  })

  it('forgets sleep when it is turned off or the router goes', async () => {
    const servers: SleepServer[] = [
      { name: 'a', sleepAfter: 5, asleepSince: new Date(0) },
      { name: 'b', sleepAfter: 5, asleepSince: new Date(0) },
    ]
    const h = harness(servers)
    servers[0]!.sleepAfter = null
    h.sleeper.changed('a')
    expect(servers[0]!.asleepSince).toBeNull()
    h.wakeable.delete('b')
    h.sleeper.recheck()
    expect(servers[1]!.asleepSince).toBeNull()
  })

  it('forgets sleep when the address goes while it is asleep', () => {
    const servers: SleepServer[] = [{ name: 'a', sleepAfter: 5, asleepSince: new Date(0) }]
    const h = harness(servers)
    h.wakeable.delete('a')
    h.sleeper.changed('a')
    expect(servers[0]!.asleepSince).toBeNull()
    expect(h.changes()).toBe(1)
  })
})

describe('sleepMinutes', () => {
  it('takes whole minutes from 5m to 24h', async () => {
    const { sleepMinutes } = await import('../shared/sleep')
    expect(['15m', '1h', '5m', '24h', '90m'].map(sleepMinutes)).toEqual([15, 60, 5, 1440, 90])
    expect(['4m', '25h', '90s', 'soon', ''].map(sleepMinutes)).toEqual([
      null,
      null,
      null,
      null,
      null,
    ])
  })
})
