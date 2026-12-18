import { describe, expect, it } from 'bun:test'
import { Registry, RegistryError } from '../server/registry'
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
    expect(dnsProviders.ids()).toEqual(['manual'])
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
