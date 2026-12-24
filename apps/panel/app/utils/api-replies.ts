/**
 * What the API routes below answer, taken from their handlers. `$fetch` and `useFetch` can't
 * work it out from the URL here (see `types:extend` in nuxt.config.ts), so say what a call
 * expects: one of these, or a type of its own.
 */
import type { H3Event } from 'h3'
import type { Serialize } from 'nitropack/types'

type Reply<Handler extends (event: H3Event) => unknown> = Serialize<Awaited<ReturnType<Handler>>>

export type PanelHealth = Reply<typeof import('../../server/api/health.get').default>
export type DiskStatus = Reply<typeof import('../../server/api/system/disk/index.get').default>
export type ServerDiskStatus = Reply<
  typeof import('../../server/api/servers/[name]/disk.get').default
>
export type PasskeyRegistration = Reply<
  typeof import('../../server/api/passkeys/register-options.post').default
>
export type PasskeySignIn = Reply<typeof import('../../server/api/auth/login-options.post').default>
