/**
 * Holds the box's session with Connect open: connects with an access token, sends a fresh token
 * before Connect's deadline, pings so idle connections survive NAT, and reconnects with backoff.
 * Messages are only data for the panel to check.
 */
import {
  PING_INTERVAL_SECONDS,
  PING_TEXT,
  PONG_TEXT,
  SESSION_CLOSE_REASONS,
  sessionServerMessageSchema,
  type SessionCloseReason,
  type SessionServerMessage,
} from './protocol'
import { ConnectError, type ConnectClient } from './client'

export interface SessionHandlers {
  onMessage?: (message: SessionServerMessage) => void
  /** The session is up (after each reconnect). */
  onOpen?: () => void
  /** The connection dropped; the session will retry. */
  onClose?: () => void
  /** The box was unlinked or taken over elsewhere; the session won't reconnect. */
  onUnlinked?: () => void
  onError?: (error: unknown) => void
}

const MAX_BACKOFF_MS = 60_000

export class BoxSession {
  private ws: WebSocket | null = null
  private timers: ReturnType<typeof setTimeout>[] = []
  private stopped = true
  private failures = 0

  constructor(
    private readonly client: ConnectClient,
    private readonly handlers: SessionHandlers = {},
  ) {}

  get open(): boolean {
    return this.ws?.readyState === WebSocket.OPEN
  }

  start() {
    this.stopped = false
    void this.connect()
  }

  stop() {
    this.stopped = true
    this.clearTimers()
    try {
      this.ws?.close(1000, 'stopping')
    } catch {
      // Already closed.
    }
    this.ws = null
  }

  private send(message: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message))
  }

  private clearTimers() {
    for (const t of this.timers) clearTimeout(t)
    this.timers = []
  }

  private async connect() {
    this.clearTimers()
    let token: string
    try {
      token = (await this.client.accessToken()).accessToken
    } catch (error) {
      if (error instanceof ConnectError && error.status === 401) return this.unlinked()
      return this.retry(error)
    }
    let ws: WebSocket
    try {
      ws = await this.client.openSocket('/v1/session', { authorization: `Bearer ${token}` })
    } catch (error) {
      return this.retry(error)
    }
    if (this.stopped) return ws.close(1000, 'stopping')
    this.ws = ws
    this.failures = 0
    const ping = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send(PING_TEXT)
    }, PING_INTERVAL_SECONDS * 1000)
    ws.addEventListener('close', () => clearInterval(ping))
    ws.addEventListener('message', (e) => {
      if (String(e.data) === PONG_TEXT) return
      let raw: unknown
      try {
        raw = JSON.parse(String(e.data))
      } catch {
        return
      }
      const parsed = sessionServerMessageSchema.safeParse(raw)
      if (!parsed.success) return
      const message = parsed.data
      if (message.type === 'hello') {
        this.scheduleReauth(message.reauthBy)
        this.handlers.onOpen?.()
      } else if (message.type === 'reauth-ok') {
        this.scheduleReauth(message.reauthBy)
      }
      this.handlers.onMessage?.(message)
      if (message.type === 'closing') this.closing(ws, message.reason)
    })
    ws.addEventListener('close', (e) => {
      if (this.ws !== ws) return
      const reason = SESSION_CLOSE_REASONS[e.code - 4000]
      if (reason) return this.closing(ws, reason)
      this.ws = null
      this.handlers.onClose?.()
      if (!this.stopped) this.retry(new Error(`Session closed (${e.code})`))
    })
  }

  private closing(ws: WebSocket, reason: SessionCloseReason) {
    if (this.ws !== ws) return
    this.ws = null
    try {
      ws.close(1000)
    } catch {
      // Already closed.
    }
    this.handlers.onClose?.()
    if (this.stopped) return
    if (reason === 'unlinked' || reason === 'replaced') return this.unlinked()
    // Another connection from this box took over.
    if (reason === 'superseded') return
    this.retry(new Error(`Session closed (${reason})`))
  }

  /** Sends a fresh token a minute before the deadline. */
  private scheduleReauth(reauthBy: number) {
    this.clearTimers()
    const delay = Math.max(0, reauthBy - Date.now() - 60_000)
    this.timers.push(
      setTimeout(async () => {
        try {
          const { accessToken } = await this.client.accessToken()
          this.send({ type: 'reauth', token: accessToken })
        } catch (error) {
          if (error instanceof ConnectError && error.status === 401) this.unlinked()
          else this.handlers.onError?.(error)
        }
      }, delay),
    )
  }

  private retry(error: unknown) {
    this.handlers.onError?.(error)
    if (this.stopped) return
    const delay = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** this.failures++)
    this.timers.push(setTimeout(() => void this.connect(), delay * (0.5 + Math.random() / 2)))
  }

  private unlinked() {
    this.stop()
    this.handlers.onUnlinked?.()
  }
}
