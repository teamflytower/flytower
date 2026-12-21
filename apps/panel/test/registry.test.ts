import { describe, expect, it } from 'bun:test'
import { createLoaders, hangarProvider, LOADER_IDS, modrinthProvider } from '@flytower/providers'
import { Registry, RegistryError } from '../server/registry'
import { contentRegistry, loaderRegistry } from '../server/sources'
import { scheduleActions } from '../server/schedules/actions'
import { backupTargetKinds, DEFAULT_TARGET_KIND, openStore } from '../server/backups/targets'
import { TASK_KINDS } from '../shared/schedules'
import { notifySenders } from '../server/notify/senders'
import { CHANNEL_KINDS } from '../shared/notify'
import { canWrite, currentDns, dnsProviders, manualDns } from '../server/dns-providers'

describe('Registry', () => {
  it('keeps providers in the order they were added', () => {
    const r = new Registry<{ id: string; n: number }>('thing')
    r.register({ id: 'b', n: 1 })
    r.register({ id: 'a', n: 2 })
    expect(r.ids()).toEqual(['b', 'a'])
    expect(r.get('a').n).toBe(2)
    expect(r.has('a')).toBe(true)
    expect(r.has('c')).toBe(false)
  })

  it('refuses a second provider with the same id', () => {
    const r = new Registry<{ id: string }>('thing')
    r.register({ id: 'a' })
    expect(() => r.register({ id: 'a' })).toThrow(RegistryError)
    expect(r.list()).toHaveLength(1)
  })

  it('names the kind when an id is unknown', () => {
    const r = new Registry<{ id: string }>('notification sender')
    expect(() => r.get('carrier-pigeon')).toThrow(
      'There is no notification sender called "carrier-pigeon".',
    )
  })
})

describe('notification senders', () => {
  it('has a sender for every kind of channel the form offers, and no others', () => {
    expect(notifySenders.ids().sort()).toEqual(Object.keys(CHANNEL_KINDS).sort())
  })
})

describe('DNS helpers', () => {
  it('has the manual helper, which reads public DNS and never writes', () => {
    expect(dnsProviders.ids()[0]).toBe('manual')
    expect(dnsProviders.list().filter(canWrite)).toEqual([])
    const manual = currentDns()
    expect(manual.id).toBe('manual')
    expect(canWrite(manual)).toBe(false)
    expect(Object.keys(manual.lookup()).sort()).toEqual(['a', 'aaaa', 'srv'])
  })

  it('counts a helper as writable only with both upsert and remove', () => {
    const noop = async () => {}
    const base = { id: 'x', lookup: manualDns.lookup }
    expect(canWrite({ ...base, upsert: noop })).toBe(false)
    expect(canWrite({ ...base, upsert: noop, remove: noop })).toBe(true)
  })
})

describe('loaders and content sources', () => {
  const offline = (async () => {
    throw new Error('offline')
  }) as unknown as typeof fetch

  it('registers every built-in loader under the id specs use', () => {
    const loaders = loaderRegistry(Object.values(createLoaders(offline)))
    expect(loaders.ids()).toEqual([...LOADER_IDS])
    for (const id of LOADER_IDS) expect(loaders.get(id).id).toBe(id)
  })

  it('registers Modrinth and Hangar as searchable sources', () => {
    const sources = contentRegistry([modrinthProvider(offline), hangarProvider(offline)])
    expect(sources.ids()).toEqual(['modrinth', 'hangar'])
    expect(() => sources.get('vanillatweaks')).toThrow(RegistryError)
  })
})

describe('schedule actions', () => {
  it('has an action for every kind of task, and no others', () => {
    expect(scheduleActions.ids().sort()).toEqual([...TASK_KINDS].sort())
  })

  it('counts restarts and trims down from their longest warning, and nothing else', () => {
    const task = { cron: '0 5 * * *', text: null, warn: [300, 60, 10], skipWhenEmpty: true }
    for (const id of ['restart', 'trim'] as const) {
      expect(scheduleActions.get(id).leadMs?.({ ...task, kind: id })).toBe(300_000)
    }
    for (const id of ['command', 'announce'] as const) {
      expect(scheduleActions.get(id).leadMs).toBeUndefined()
    }
  })

  it('takes the lock late for a restart, leaves it to a trim, and holds it for the rest', () => {
    expect(scheduleActions.get('restart').lock).toBe('late')
    expect(scheduleActions.get('trim').lock).toBe('self')
    expect(scheduleActions.get('command').lock ?? 'hold').toBe('hold')
    expect(scheduleActions.get('announce').lock ?? 'hold').toBe('hold')
  })
})

describe('backup target kinds', () => {
  it('has S3 as the only kind, and opens every target through it', () => {
    expect(backupTargetKinds.ids()).toEqual(['s3'])
    expect(DEFAULT_TARGET_KIND).toBe('s3')
    const store = openStore({
      endpoint: 'https://s3.example.com',
      region: 'auto',
      bucket: 'flytower',
      accessKeyId: 'id',
      secretAccessKey: 'secret',
    })
    expect(Object.keys(store).sort()).toEqual(['delete', 'get', 'list', 'put', 'size'])
    expect(() => openStore({} as never, 'tape')).toThrow(RegistryError)
  })
})
