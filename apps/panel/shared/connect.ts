/** Flytower Connect as the System, Integrations page sees it. */
export interface ConnectEntitlements {
  hostnames?: number
  backup_gb?: number
  uptime_interval?: number
}

export type ConnectState =
  | {
      linked: false
      /** Set while a link code waits for approval. */
      linking: { userCode: string; verificationUrl: string; expiresAt: number } | null
      /** How the last link attempt ended, if it didn't work. */
      lastOutcome: 'denied' | 'expired' | 'failed' | null
      error: string | null
    }
  | {
      linked: true
      boxId: string
      name: string
      linkedAt: number
      /** Whether the session with Connect is up now. */
      online: boolean
      hostnames: string[]
      entitlements: ConnectEntitlements
      error: string | null
    }
