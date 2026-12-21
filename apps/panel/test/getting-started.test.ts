import { describe, expect, it } from 'bun:test'
import { gettingStarted } from '../shared/getting-started'
import type { Access } from '../shared/permissions'

const none = {
  servers: 0,
  serversWithAddress: 0,
  people: 0,
  invites: 0,
  channels: 0,
  offsiteTargets: 0,
}
const admin = {
  all: [
    'servers.create',
    'system.network',
    'people.invite',
    'system.notifications',
    'system.integrations',
  ],
  servers: {},
} as unknown as Access

describe('getting started', () => {
  it('starts with only the passkey done', () => {
    const items = gettingStarted(admin, none)
    expect(items.map((i) => [i.id, i.done])).toEqual([
      ['passkey', true],
      ['server', false],
      ['address', false],
      ['invite', false],
      ['alerts', false],
      ['offsite', false],
    ])
  })

  it('ticks items from what is set up', () => {
    const items = gettingStarted(admin, {
      servers: 1,
      serversWithAddress: 1,
      people: 0,
      invites: 1,
      channels: 2,
      offsiteTargets: 0,
    })
    expect(items.filter((i) => !i.done).map((i) => i.id)).toEqual(['offsite'])
  })

  it('leaves out what the person cannot do', () => {
    const ops = { all: ['servers.create', 'system.network'], servers: {} } as unknown as Access
    expect(gettingStarted(ops, none).map((i) => i.id)).toEqual(['passkey', 'server', 'address'])
  })

  it('is empty for someone who cannot change the system', () => {
    const helper = { all: ['servers.create', 'people.invite'], servers: {} } as unknown as Access
    expect(gettingStarted(helper, none)).toEqual([])
  })
})
