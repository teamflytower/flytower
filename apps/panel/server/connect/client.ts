/**
 * Talks to Flytower Connect for one box: linking, access tokens and the box routes. It keeps no
 * state beyond a cached access token; the Connect service stores the key and box id.
 */
import { z } from 'zod'
import {
  accessTokenSchema,
  ASSERTION_SECONDS,
  AUDIENCE,
  bucketAccessSchema,
  hashRecoveryCode,
  linkOutcomeSchema,
  linkStartedSchema,
  signJws,
  type AccessToken,
  type BoxKey,
  type LinkOutcome,
  type LinkStarted,
} from './protocol'

/** Bun's WebSocket takes headers. */
type HeaderWebSocket = new (url: string, options: { headers: Record<string, string> }) => WebSocket

/** How the client reaches Connect. Tests swap it for a local server. */
export interface Transport {
  fetch(request: Request): Promise<Response>
  /** Opens a WebSocket and resolves once it is open. */
  openSocket(url: URL, headers: Record<string, string>): Promise<WebSocket>
}

export const networkTransport: Transport = {
  fetch: (request) => fetch(request),
  openSocket: (url, headers) =>
    new Promise((resolve, reject) => {
      const wsUrl = new URL(url)
      wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:'
      const ws = new (WebSocket as unknown as HeaderWebSocket)(wsUrl.href, { headers })
      ws.addEventListener('open', () => resolve(ws), { once: true })
      ws.addEventListener('error', () => reject(new Error("Couldn't reach Connect")), {
        once: true,
      })
      ws.addEventListener('close', (e) => reject(new Error(`Refused (${e.code})`)), {
        once: true,
      })
    }),
}

export class ConnectError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message)
  }
}

const uploadSchema = bucketAccessSchema.extend({ id: z.string(), key: z.string() })
const readSchema = bucketAccessSchema.extend({ prefix: z.string() })
const usageSchema = z.object({ usedBytes: z.number(), limitBytes: z.number() })

export type BackupUpload = z.infer<typeof uploadSchema>
export type BackupRead = z.infer<typeof readSchema>
export type BackupUsage = z.infer<typeof usageSchema>

/** Waits `ms`, or less if `signal` aborts first. */
function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done, { once: true })
  })
}

export class ConnectClient {
  private token: AccessToken | null = null

  constructor(
    readonly apiUrl: string,
    readonly key: BoxKey,
    public boxId: string | null = null,
    readonly transport: Transport = networkTransport,
  ) {}

  openSocket(path: string, headers: Record<string, string>) {
    return this.transport.openSocket(new URL(path, this.apiUrl), headers)
  }

  private async call(path: string, init: RequestInit = {}): Promise<unknown> {
    let res: Response
    try {
      res = await this.transport.fetch(
        new Request(new URL(path, this.apiUrl).href, {
          ...init,
          headers: { 'content-type': 'application/json', ...init.headers },
        }),
      )
    } catch {
      throw new ConnectError(0, "Couldn't reach Connect.")
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as {
        statusMessage?: string
        data?: unknown
      } | null
      throw new ConnectError(res.status, body?.statusMessage ?? res.statusText, body?.data)
    }
    return res.json()
  }

  // Linking.

  /** Starts linking: the person approves `userCode` at `verificationUrl`. */
  async startLink(panelVersion?: string): Promise<LinkStarted> {
    return linkStartedSchema.parse(
      await this.call('/v1/link', {
        method: 'POST',
        body: JSON.stringify({ publicKey: this.key.publicKey, panelVersion }),
      }),
    )
  }

  async linkStatus(deviceCode: string): Promise<LinkOutcome> {
    return linkOutcomeSchema.parse(
      await this.call('/v1/link/status', { headers: { authorization: `Device ${deviceCode}` } }),
    )
  }

  /**
   * Waits for the person to decide, on a socket Connect pushes the outcome down. If the socket
   * drops, checks once and opens a new one.
   */
  async waitForLink(deviceCode: string, signal?: AbortSignal): Promise<LinkOutcome> {
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw new Error('Stopped waiting')
      const outcome = await this.waitOnce(deviceCode, signal)
      if (outcome && outcome.status !== 'pending') return this.linked(outcome)
      if (signal?.aborted) throw new Error('Stopped waiting')
      const checked = await this.linkStatus(deviceCode)
      if (checked.status !== 'pending') return this.linked(checked)
      await sleep(Math.min(30_000, 1000 * 2 ** attempt), signal)
    }
  }

  private linked(outcome: LinkOutcome) {
    if (outcome.status === 'approved') this.boxId = outcome.boxId
    return outcome
  }

  private async waitOnce(deviceCode: string, signal?: AbortSignal): Promise<LinkOutcome | null> {
    let ws: WebSocket
    try {
      ws = await this.openSocket('/v1/link/wait', { authorization: `Device ${deviceCode}` })
    } catch {
      return null
    }
    if (signal?.aborted) {
      ws.close()
      return null
    }
    return new Promise((resolve) => {
      let last: LinkOutcome | null = null
      const abort = () => ws.close()
      signal?.addEventListener('abort', abort, { once: true })
      const done = () => {
        signal?.removeEventListener('abort', abort)
        resolve(last)
      }
      ws.addEventListener('message', (e) => {
        try {
          const parsed = linkOutcomeSchema.safeParse(JSON.parse(String(e.data)))
          if (parsed.success) last = parsed.data
        } catch {
          // Not JSON: ignore it.
        }
      })
      ws.addEventListener('close', done)
      ws.addEventListener('error', done)
    })
  }

  // Tokens.

  /** A self-signed, single-use proof that this box holds its key. */
  async assertion(): Promise<string> {
    if (!this.boxId) throw new ConnectError(0, 'This box is not linked.')
    const iat = Math.floor(Date.now() / 1000)
    return signJws(this.key.privateKey, 'box-assertion+jwt', {
      iss: this.boxId,
      aud: AUDIENCE,
      iat,
      exp: iat + ASSERTION_SECONDS,
      jti: Buffer.from(crypto.getRandomValues(new Uint8Array(18))).toString('base64url'),
    })
  }

  /** A current access token, fetched afresh when the cached one has under two minutes left. */
  async accessToken(): Promise<AccessToken> {
    if (this.token && this.token.expiresAt - Date.now() > 120_000) return this.token
    this.token = accessTokenSchema.parse(
      await this.call('/v1/token', {
        method: 'POST',
        body: JSON.stringify({ assertion: await this.assertion() }),
      }),
    )
    return this.token
  }

  private async asBox(path: string, init: RequestInit): Promise<unknown> {
    const { accessToken } = await this.accessToken()
    return this.call(path, {
      ...init,
      headers: { ...init.headers, authorization: `Bearer ${accessToken}` },
    })
  }

  // Box routes.

  /** Stores a recovery code's hash; the code itself stays in the recovery kit. */
  async setRecoveryCode(code: string): Promise<void> {
    await this.asBox('/v1/box/recovery-code', {
      method: 'PUT',
      body: JSON.stringify({ codeHash: await hashRecoveryCode(code) }),
    })
  }

  /** Unlinks this box. Its key stops working at once. */
  async unlink(): Promise<void> {
    await this.asBox('/v1/box/unlink', { method: 'POST', body: '{}' })
    this.token = null
  }

  // Managed backups.

  /** Asks to upload one encrypted copy (`<server>/<file>.age`); the keys write that object only. */
  async startBackupUpload(name: string, size: number): Promise<BackupUpload> {
    return uploadSchema.parse(
      await this.asBox('/v1/backups/uploads', {
        method: 'POST',
        body: JSON.stringify({ name, size }),
      }),
    )
  }

  /** Says the upload has finished. */
  async completeBackupUpload(id: string): Promise<{ name: string; size: number }> {
    return z.object({ name: z.string(), size: z.number() }).parse(
      await this.asBox(`/v1/backups/uploads/${encodeURIComponent(id)}/complete`, {
        method: 'POST',
        body: '{}',
      }),
    )
  }

  /** Read-only keys for this box's own folder, to list and restore. */
  async backupReadAccess(): Promise<BackupRead> {
    return readSchema.parse(await this.asBox('/v1/backups/read', { method: 'POST', body: '{}' }))
  }

  /** Deletes a copy, or has it deleted once the bucket's lock lets go. */
  async deleteBackup(name: string): Promise<{ deleted: boolean; deleteAfter: number | null }> {
    return z
      .object({ deleted: z.boolean(), deleteAfter: z.number().nullable() })
      .parse(
        await this.asBox(
          `/v1/backups/objects/${name.split('/').map(encodeURIComponent).join('/')}`,
          { method: 'DELETE' },
        ),
      )
  }

  async backupUsage(): Promise<BackupUsage> {
    return usageSchema.parse(await this.asBox('/v1/backups/usage', { method: 'GET' }))
  }
}
