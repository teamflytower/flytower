import type { Access } from '#shared/permissions'
import type { DateTimePrefs } from '#shared/date-time'

export interface AuthState {
  needsSetup: boolean
  setupVerified: boolean
  user: { id: number; name: string } | null
  /** What this person can do; null when signed out. */
  access: Access | null
  theme: 'system' | 'light' | 'dark'
  /** How dates and times show for this person. */
  dateTime: DateTimePrefs
  mustEnrolPasskey: boolean
  elevated: boolean
  /** Whether Report a problem offers Flytower and GitHub, or only Tell an admin. */
  reportsOffered: boolean
  /** Whether this build can send opt-in telemetry. */
  telemetry: boolean
}

/** Shared auth state; `refresh()` after anything that changes the session. */
export function useAuthState() {
  const state = useState<AuthState | null>('auth-state', () => null)
  async function refresh() {
    state.value = await $fetch<AuthState>('/api/auth/state')
    return state.value
  }
  return { state, refresh }
}
