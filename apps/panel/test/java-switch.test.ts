import { describe, expect, it } from 'bun:test'
import type { Result } from '@flytower/protocol'
import { openDb, schema } from '../server/db'
import { JavaSwitches } from '../server/java-switch'

type Running = Result<'runtime.prune'>['running']

function setup() {
  const db = openDb(':memory:')
  let running: Running = {}
  let prunes = 0
  let changes = 0
  let servers = ['survival', 'lobby', 'creative']
  const switches = new JavaSwitches({
    db,
    prune: async () => {
      prunes++
      return { removed: [], running }
    },
    servers: () => servers,
    changed: () => changes++,
    retryMs: 5,
    retries: 2,
  })
  return {
    db,
    switches,
    setRunning: (r: Running) => (running = r),
    setServers: (s: string[]) => (servers = s),
    prunes: () => prunes,
    changes: () => changes,
    activity: () =>
      db
        .select()
        .from(schema.audit)
        .all()
        .map((a) => [a.action, a.target, a.detail]),
  }
}

const status = (active: 'active' | 'inactive' | 'failed', since: string | null = null) => ({
  active,
  since,
})

describe('Java switches', () => {
  it('records the switch when a waiting server starts on the new build', async () => {
    const t = setup()
    t.switches.expect(['survival', 'lobby'], 21, '21.0.5+11', '21.0.6+7')
    expect(t.switches.waiting(21)).toEqual(['lobby', 'survival'])
    expect(t.switches.waiting(25)).toEqual([])
    expect(t.changes()).toBe(1)

    // First sight of the servers after an update: they still run the old build.
    t.setRunning({
      survival: { major: 21, version: '21.0.5+11' },
      lobby: { major: 21, version: '21.0.5+11' },
    })
    t.switches.observe({ survival: status('active', 'a'), lobby: status('active', 'b') })
    await t.switches.reconcile()
    expect(t.activity()).toEqual([])

    // The same state again is no news.
    const before = t.prunes()
    t.switches.observe({ survival: status('active', 'a') })
    await t.switches.reconcile()
    expect(t.prunes()).toBe(before + 1) // only the explicit call above

    // survival restarts on the new build.
    t.setRunning({
      survival: { major: 21, version: '21.0.6+7' },
      lobby: { major: 21, version: '21.0.5+11' },
    })
    t.switches.observe({ survival: status('active', 'c') })
    await t.switches.reconcile()
    expect(t.activity()).toEqual([
      ['server.java_switched', 'survival', { major: 21, from: '21.0.5+11', to: '21.0.6+7' }],
    ])
    expect(t.switches.waiting(21)).toEqual(['lobby'])
  })

  it('ignores servers that are not waiting, and forgets deleted ones', async () => {
    const t = setup()
    t.switches.observe({ creative: status('active', 'a') })
    await t.switches.reconcile()
    // Nothing waiting at the first look, so only the explicit call asked the agent.
    expect(t.prunes()).toBe(1)
    t.switches.expect(['lobby'], 21, '21.0.5+11', '21.0.6+7')
    t.setServers(['survival'])
    t.switches.observe({ lobby: status('inactive') })
    await t.switches.reconcile()
    expect(t.switches.pending()).toEqual({})
  })

  it('stops waiting, quietly, when a server moves to another Java', async () => {
    const t = setup()
    t.switches.expect(['survival'], 17, '17.0.10+7', '17.0.11+9')
    t.setRunning({ survival: { major: 21, version: '21.0.6+7' } })
    t.switches.observe({ survival: status('active', 'a') })
    await t.switches.reconcile()
    expect(t.switches.waiting(17)).toEqual([])
    expect(t.activity()).toEqual([])
  })

  it('keeps the first old build across two updates', () => {
    const t = setup()
    t.switches.expect(['lobby'], 21, '21.0.4+7', '21.0.5+11')
    t.switches.expect(['lobby'], 21, '21.0.5+11', '21.0.6+7')
    expect(t.switches.pending()).toEqual({
      lobby: { major: 21, from: '21.0.4+7', to: '21.0.6+7' },
    })
  })

  it('looks again when a server started before Java was running', async () => {
    const t = setup()
    t.switches.expect(['survival'], 21, '21.0.5+11', '21.0.6+7')
    t.switches.observe({ survival: status('active', 'a') })
    await t.switches.reconcile()
    expect(t.activity()).toEqual([])
    t.setRunning({ survival: { major: 21, version: '21.0.6+7' } })
    await Bun.sleep(30)
    await t.switches.reconcile()
    expect(t.activity()).toHaveLength(1)
    t.switches.stop()
  })
})
