import type { Permission } from './permissions'

/**
 * Permissions no API key gets, whatever its owner can do, so a leaked key can't bring anyone
 * in, hand out access or open a shell (#127).
 */
export const KEY_FORBIDDEN: readonly Permission[] = [
  'people.invite',
  'people.manage',
  'roles.manage',
  'access.manage',
  'system.ssh',
]

export const KEY_EXPIRY_DAYS = { '30d': 30, '90d': 90, '365d': 365, never: null } as const
export type KeyExpiry = keyof typeof KEY_EXPIRY_DAYS

export const KEY_EXPIRY_LABELS: Record<KeyExpiry, string> = {
  '30d': '30 days',
  '90d': '90 days',
  '365d': 'A year',
  never: 'Never',
}

/** A key as the panel lists it. The secret is only ever shown once, when it's made. */
export interface ApiKeyView {
  id: number
  name: string
  /** `fty_` and the key's public id: enough to tell keys apart, useless on its own. */
  prefix: string
  permissions: Permission[] | null
  servers: string[] | null
  destructive: boolean
  createdBy: string | null
  createdAt: string
  expiresAt: string | null
  lastUsedAt: string | null
  lastUsedIp: string | null
}
