/**
 * Flytower Connect for this panel: linking with a code the owner approves in their Connect
 * account, holding the session, and unlinking. Off until someone links. The box's private key and
 * recovery code are kept sealed in the settings table.
 */
import type { Db } from '../db'
import { deleteSetting, getSetting, setSetting } from '../settings'
import type { ConnectState } from '../../shared/connect'
import { ConnectClient, ConnectError, networkTransport, type Transport } from './client'
import { BoxSession } from './session'
import { generateBoxKey, generateRecoveryCode, type BoxKey, type Entitlements } from './protocol'

/** What the settings table keeps about the link. */
export interface StoredConnect {
  apiUrl: string
  boxId: string
  name: string
  publicKey: string
  privateKeySealed: string
  recoveryCodeSealed: string
  /** False until Connect has the recovery code's hash; sent again until it does. */
  recoveryCodeSent?: boolean
  linkedAt: number
}

export interface ConnectDeps {
  db: Db
  apiUrl: () => string
  version: () => string
  seal: (plain: string) => Promise<string>
  unseal: (sealed: string) => Promise<string>
  transport?: Transport
  /** Told when the link changes, for the activity log and the page. */
  onChange?: (
    event: 'linked' | 'unlinked-elsewhere',
    detail?: { by?: number; name?: string },
  ) => void
}

interface Linking {
  /** Who started it, for the activity log. */
  by?: number
  key: BoxKey
  client: ConnectClient
  userCode: string
  verificationUrl: string
  expiresAt: number
  abort: AbortController
  done: Promise<void>
}

export class ConnectService {
  private linking: Linking | null = null
  private lastOutcome: 'denied' | 'expired' | 'failed' | null = null
  private error: string | null = null
  private session: BoxSession | null = null
  private client: ConnectClient | null = null
  private live: { hostnames: string[]; names: string[]; entitlements: Entitlements } = {
    hostnames: [],
    names: [],
    entitlements: {},
  }
  private listeners = new Set<() => void>()
  private recoveryRetry: ReturnType<typeof setTimeout> | undefined
  private recoveryFailures = 0
  private recoverySending: Promise<boolean> | null = null

  constructor(private deps: ConnectDeps) {}

  private stored(): StoredConnect | undefined {
    return getSetting(this.deps.db, 'connect.box')
  }

  state(): ConnectState {
    const s = this.stored()
    if (!s) {
      const l = this.linking
      return {
        linked: false,
        linking: l
          ? { userCode: l.userCode, verificationUrl: l.verificationUrl, expiresAt: l.expiresAt }
          : null,
        lastOutcome: this.lastOutcome,
        error: this.error,
      }
    }
    return {
      linked: true,
      boxId: s.boxId,
      name: s.name,
      linkedAt: s.linkedAt,
      online: this.session?.open ?? false,
      hostnames: this.live.hostnames.length ? this.live.hostnames : this.live.names,
      entitlements: this.live.entitlements,
      error: this.error,
    }
  }

  /** Resolves on the next change of state (or after `ms`), for a page waiting on a link. */
  changed(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.listeners.delete(done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      this.listeners.add(done)
    })
  }

  private emit() {
    for (const l of [...this.listeners]) l()
  }

  /** The client for a linked box, for other parts of the panel (managed backups). */
  async linkedClient(): Promise<ConnectClient | null> {
    const s = this.stored()
    if (!s) return null
    if (!this.client || this.client.boxId !== s.boxId) {
      const key = { publicKey: s.publicKey, privateKey: await this.deps.unseal(s.privateKeySealed) }
      this.client = new ConnectClient(s.apiUrl, key, s.boxId, this.transport())
    }
    return this.client
  }

  private transport() {
    return this.deps.transport ?? networkTransport
  }

  /**
   * Gives Connect the recovery code's hash if it doesn't have it yet. On failure, tries again
   * with backoff (and on each session open) until it lands. Returns whether Connect has it.
   */
  private sendRecoveryCode(client: ConnectClient): Promise<boolean> {
    // One send at a time: the session opening and start-up can ask together.
    this.recoverySending ??= this.trySendRecoveryCode(client).finally(() => {
      this.recoverySending = null
    })
    return this.recoverySending
  }

  private async trySendRecoveryCode(client: ConnectClient): Promise<boolean> {
    const s = this.stored()
    if (!s) return false
    if (s.recoveryCodeSent !== false) return true
    clearTimeout(this.recoveryRetry)
    try {
      await client.setRecoveryCode(await this.deps.unseal(s.recoveryCodeSealed))
      const now = this.stored()
      if (now?.boxId === s.boxId) {
        setSetting(this.deps.db, 'connect.box', { ...now, recoveryCodeSent: true })
      }
      this.recoveryFailures = 0
      return true
    } catch (err) {
      this.error = `Couldn't save the recovery code with Connect yet: ${
        err instanceof Error ? err.message.slice(0, 200) : 'unknown error'
      }`
      const delay = Math.min(15 * 60_000, 30_000 * 2 ** this.recoveryFailures++)
      this.recoveryRetry = setTimeout(async () => {
        // The link may have changed meanwhile: use the client for the link as it is now.
        const now = await this.linkedClient()
        if (now) void this.sendRecoveryCode(now)
      }, delay)
      this.emit()
      return false
    }
  }

  /** Starts the session if the panel is linked. Called at start-up. */
  async start() {
    const client = await this.linkedClient()
    if (!client || this.session) return
    void this.sendRecoveryCode(client)
    this.session = new BoxSession(client, {
      onOpen: () => {
        this.error = null
        void this.sendRecoveryCode(client)
        this.emit()
      },
      onClose: () => this.emit(),
      onMessage: (m) => {
        if (m.type === 'hello') {
          this.live = { names: m.names, hostnames: m.hostnames ?? [], entitlements: m.entitlements }
        } else if (m.type === 'names') {
          this.live = { ...this.live, names: m.names, hostnames: m.hostnames ?? [] }
        } else if (m.type === 'entitlements') {
          this.live = { ...this.live, entitlements: m.entitlements }
        } else if (m.type === 'error') {
          this.error = m.message.slice(0, 300)
        } else {
          return
        }
        this.emit()
      },
      onError: (err) => {
        this.error = err instanceof Error ? err.message.slice(0, 300) : 'Connection failed.'
      },
      onUnlinked: () => {
        this.forget()
        this.deps.onChange?.('unlinked-elsewhere')
      },
    })
    this.session.start()
  }

  stop() {
    clearTimeout(this.recoveryRetry)
    this.session?.stop()
    this.session = null
    this.linking?.abort.abort()
    this.linking = null
  }

  /** Starts linking: returns the code to approve in the Connect account. */
  async startLink(by?: number): Promise<ConnectState> {
    if (this.stored()) throw new ConnectError(409, 'This panel is already linked.')
    this.linking?.abort.abort()
    const key = await generateBoxKey()
    const client = new ConnectClient(this.deps.apiUrl(), key, null, this.transport())
    const started = await client.startLink(this.deps.version())
    const abort = new AbortController()
    const linking: Linking = {
      by,
      key,
      client,
      userCode: started.userCode,
      verificationUrl: started.verificationUrl,
      expiresAt: started.expiresAt,
      abort,
      done: Promise.resolve(),
    }
    this.linking = linking
    this.lastOutcome = null
    this.error = null
    linking.done = this.waitForLink(linking, started.deviceCode)
    this.emit()
    return this.state()
  }

  private async waitForLink(l: Linking, deviceCode: string) {
    try {
      const timeout = setTimeout(() => l.abort.abort(), Math.max(0, l.expiresAt - Date.now()))
      const outcome = await l.client
        .waitForLink(deviceCode, l.abort.signal)
        .finally(() => clearTimeout(timeout))
      if (this.linking !== l) return
      if (outcome.status === 'approved') {
        // Keep the key first: the box is linked on Connect now, whatever happens next.
        const code = generateRecoveryCode()
        setSetting(this.deps.db, 'connect.box', {
          apiUrl: l.client.apiUrl,
          boxId: outcome.boxId,
          name: outcome.name,
          publicKey: l.key.publicKey,
          privateKeySealed: await this.deps.seal(l.key.privateKey),
          recoveryCodeSealed: await this.deps.seal(code),
          recoveryCodeSent: false,
          linkedAt: Date.now(),
        })
        this.linking = null
        this.live = { names: [outcome.name], hostnames: [], entitlements: {} }
        this.deps.onChange?.('linked', { by: l.by, name: outcome.name })
        await this.start()
      } else {
        this.linking = null
        this.lastOutcome = outcome.status === 'pending' ? 'expired' : outcome.status
      }
    } catch (err) {
      if (this.linking !== l) return
      this.linking = null
      this.lastOutcome = l.abort.signal.aborted ? 'expired' : 'failed'
      this.error = err instanceof Error ? err.message.slice(0, 300) : null
    } finally {
      this.emit()
    }
  }

  /** Stops waiting for a link code. */
  cancelLink(): ConnectState {
    const l = this.linking
    this.linking = null
    l?.abort.abort()
    this.emit()
    return this.state()
  }

  /** The recovery code, for the recovery kit. Takes the box back after a rebuild. */
  async recoveryCode(): Promise<string | null> {
    const s = this.stored()
    if (!s) return null
    // A code Connect doesn't have yet wouldn't work after a rebuild: never hand that one out.
    const client = await this.linkedClient()
    if (!client || !(await this.sendRecoveryCode(client))) {
      throw new ConnectError(
        503,
        "The recovery code isn't saved with Connect yet. Try again in a minute.",
      )
    }
    return this.deps.unseal(s.recoveryCodeSealed)
  }

  /**
   * Unlinks: tells Connect, then forgets the link here. If Connect can't be reached the link is
   * still forgotten here, and the owner can remove the box from their account.
   */
  async unlink(): Promise<{ reached: boolean }> {
    const client = await this.linkedClient()
    let reached = false
    if (client) {
      try {
        await client.unlink()
        reached = true
      } catch (err) {
        // Already unlinked there counts as done.
        reached = err instanceof ConnectError && err.status === 401
      }
    }
    this.forget()
    return { reached }
  }

  private forget() {
    clearTimeout(this.recoveryRetry)
    this.recoveryFailures = 0
    this.session?.stop()
    this.session = null
    this.client = null
    this.live = { names: [], hostnames: [], entitlements: {} }
    deleteSetting(this.deps.db, 'connect.box')
    this.emit()
  }
}
