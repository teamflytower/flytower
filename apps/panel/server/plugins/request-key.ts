import { useEvent } from 'nitropack/runtime'
import { setApiKeySource } from '../db/request-key'
import type { KeyActor } from '../auth/api-keys'

/** Lets the audit table record the API key behind each action (see db/request-key.ts). */
export default defineNitroPlugin(() => {
  setApiKeySource(() => (useEvent().context.apiKey as KeyActor | undefined)?.keyName ?? null)
})
