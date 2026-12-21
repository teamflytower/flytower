/**
 * The Getting started list on the Servers page: what a new install usually wants next, each
 * ticked from what's already true rather than from clicks.
 */
import { can, type Access, type Permission } from './permissions'

export const GETTING_STARTED = [
  { id: 'passkey', label: 'Set up your passkey', to: null, need: null },
  { id: 'server', label: 'Create a server', to: '/servers/new', need: 'servers.create' },
  {
    id: 'address',
    label: 'Give servers an address',
    to: '/system/addresses',
    need: 'system.network',
  },
  { id: 'invite', label: 'Invite people', to: '/access', need: 'people.invite' },
  { id: 'alerts', label: 'Get alerts', to: '/system/notifications', need: 'system.notifications' },
  {
    id: 'offsite',
    label: 'Keep backups off the machine',
    to: '/system/storage',
    need: 'system.integrations',
  },
] as const satisfies readonly {
  id: string
  label: string
  to: string | null
  need: Permission | null
}[]

export type GettingStartedId = (typeof GETTING_STARTED)[number]['id']

export interface GettingStartedItem {
  id: GettingStartedId
  label: string
  to: string | null
  done: boolean
}

/** What's set up so far, counted by the panel. */
export interface SetUpSoFar {
  servers: number
  serversWithAddress: number
  /** Other people with an account, and invites made. */
  people: number
  invites: number
  channels: number
  offsiteTargets: number
}

/** The items this person can act on, each with whether it's done. */
export function gettingStarted(access: Access, now: SetUpSoFar): GettingStartedItem[] {
  const done: Record<GettingStartedId, boolean> = {
    passkey: true,
    server: now.servers > 0,
    address: now.serversWithAddress > 0,
    invite: now.people > 0 || now.invites > 0,
    alerts: now.channels > 0,
    offsite: now.offsiteTargets > 0,
  }
  const mine = GETTING_STARTED.filter((i) => i.need === null || can(access, i.need))
  // The list is for whoever runs the panel: someone who can change none of the system has no use for it.
  if (!mine.some((i) => i.need?.startsWith('system.'))) return []
  return mine.map((i) => ({
    id: i.id,
    label: i.label,
    to: i.to,
    done: done[i.id],
  }))
}
