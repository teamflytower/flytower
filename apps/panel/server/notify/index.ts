/**
 * Notifications. The rest of the panel calls `notify()` with a typed event and doesn't know
 * about Discord, ntfy or webhooks. This module picks the channels that want the event, keeps
 * the same alert from repeating within its quiet period, sends a "back to normal" message
 * when a problem clears, and delivers in the background with retries. A failed delivery is
 * recorded on its channel and logged, and never raises another alert.
 */
import { and, eq } from 'drizzle-orm'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { isLocalAddress } from '../local-address'
import { z } from 'zod'
import { schema, type Db } from '../db'
import {
  CHANNEL_KINDS,
  EVENT_KINDS,
  PERSONAL_KINDS,
  PERSONAL_LIMIT,
  canHear,
  type ChannelKind,
  type ChannelView,
  type EventKind,
} from '../../shared/notify'
import type { Access } from '../../shared/permissions'
import { isDiscordWebhook, sendDiscord } from './discord'
import { sendNtfy, splitTopicUrl } from './ntfy'
import { sendWebhook } from './webhook'
import {
  DeliveryError,
  type Destination,
  type Message,
  type NotifyEvent,
  type Sender,
} from './types'

export { DeliveryError, type NotifyEvent } from './types'

type Fetch = (input: string, init?: RequestInit) => Promise<Response>
type Channel = typeof schema.notifyChannels.$inferSelect
type PersonalChannel = typeof schema.userNotifyChannels.$inferSelect
/** Install-wide channels are `system:<id>`, a person's own are `personal:<id>`. */
type ChannelRef = { personal: boolean; id: number }

export const SENDERS: Record<ChannelKind, Sender> = {
  discord: sendDiscord,
  ntfy: sendNtfy,
  webhook: sendWebhook,
}

/** How long the same problem stays quiet after it's been sent. */
export const QUIET_MS: Partial<Record<EventKind, number>> = {
  'backup.failed': 30 * 60_000,
  'offsite.failed': 30 * 60_000,
  // Quiet only while it's still down; once it's back up, the next crash is sent.
  'server.crashed': 10 * 60_000,
  'server.crash_loop': 30 * 60_000,
  'server.unresponsive': 30 * 60_000,
  'schedule.failed': 30 * 60_000,
}

/** Disk warnings: at 85% and 95%, and back to normal below 80%. */
export const DISK_LEVELS = [85, 95] as const
export const DISK_CLEAR = 80

const RETRY_MS = [5_000, 30_000, 120_000]

export interface NotifyDeps {
  db: Db
  fetch?: Fetch
  seal: (plain: string) => Promise<string>
  unseal: (sealed: string) => Promise<string>
  /** The panel's public address, like https://panel.example.com, for links. */
  origin: () => string | null
  /** A server's display name, or null if there's no such server. */
  displayName: (server: string) => string | null
  /** The install's name and logo (a PNG path, if any), from its branding. */
  brand?: () => { name: string; pngLogo: string | null }
  /**
   * What a person can do right now, or null if they're gone. Personal channels only get events
   * their owner may hear about (see `canHear`); without this, none are sent.
   */
  accessOf?: (userId: number) => Access | null
  /** A host name's addresses, for keeping personal channels off the box's own network. */
  resolve?: (host: string) => Promise<string[]>
  now?: () => Date
  /** Delays between delivery attempts; tests shorten them. */
  retryMs?: number[]
  sleep?: (ms: number) => Promise<void>
}

export class NotifyError extends Error {}

const Name = z.string().trim().min(1, 'Give it a name.').max(40)
const Url = z.string().trim().url('That isn’t a web address.').max(500)

export const ChannelInput = z.object({
  name: Name,
  kind: z.enum(Object.keys(CHANNEL_KINDS) as [ChannelKind]),
  url: Url,
  /** ntfy token or webhook signing secret. */
  secret: z.string().trim().max(200).nullish(),
  events: z.array(z.enum(Object.keys(EVENT_KINDS) as [EventKind])).max(50),
  servers: z.array(z.string().max(40)).max(200).default([]),
  enabled: z.boolean().default(true),
})
export type ChannelInput = z.infer<typeof ChannelInput>

/** Editing: leave the URL or secret out to keep what's stored; a null secret removes it. */
export const ChannelPatch = ChannelInput.extend({ url: Url.optional() })
export type ChannelPatch = z.infer<typeof ChannelPatch>

/** A person's own channel: Discord or ntfy only. */
export const PersonalInput = ChannelInput.extend({ kind: z.enum(PERSONAL_KINDS) })
export type PersonalInput = z.infer<typeof PersonalInput>
export const PersonalPatch = PersonalInput.extend({ url: Url.optional() })
export type PersonalPatch = z.infer<typeof PersonalPatch>

/** Checks the URL suits the kind of channel; throws a NotifyError saying what's wrong. */
export function checkUrl(kind: ChannelKind, url: string) {
  if (!/^https?:\/\//i.test(url)) throw new NotifyError('The address should start with https://.')
  if (kind === 'discord' && !isDiscordWebhook(url)) {
    throw new NotifyError(
      'That isn’t a Discord webhook address. In Discord, open the channel’s settings, Integrations, Webhooks, and copy the webhook URL.',
    )
  }
  if (kind === 'ntfy') {
    try {
      splitTopicUrl(url)
    } catch (err) {
      throw new NotifyError((err as Error).message)
    }
  }
}

/** The URL with anything secret hidden: Discord's token, most of an ntfy topic, a path. */
export function maskUrl(kind: ChannelKind, url: string): string {
  const u = new URL(url)
  if (kind === 'discord') {
    const id = u.pathname.split('/').find((p) => /^\d+$/.test(p)) ?? ''
    return `${u.host}/api/webhooks/${id}/••••`
  }
  if (kind === 'ntfy') {
    const { topic } = splitTopicUrl(url)
    return `${u.host}/${topic.slice(0, 3)}••••`
  }
  const first = u.pathname.split('/').filter(Boolean)[0]
  return `${u.protocol}//${u.host}/${first ? `${first.slice(0, 12)}…` : ''}`
}

function view(c: Channel | PersonalChannel): ChannelView {
  return {
    id: c.id,
    name: c.name,
    kind: c.kind,
    target: c.target,
    hasSecret: !!c.secretSealed,
    events: c.events.filter((e): e is EventKind => Object.hasOwn(EVENT_KINDS, e)),
    servers: c.servers,
    enabled: c.enabled,
    lastSentAt: c.lastSentAt?.toISOString() ?? null,
    lastError: c.lastError,
    lastErrorAt: c.lastErrorAt?.toISOString() ?? null,
  }
}

export class NotifyService {
  private now: () => Date
  private fetch: Fetch
  private retry: number[]
  private sleep: (ms: number) => Promise<void>
  /** One delivery at a time per channel, in order, so Discord's rate limit is respected. */
  private chains = new Map<string, Promise<void>>()

  constructor(private deps: NotifyDeps) {
    this.now = deps.now ?? (() => new Date())
    this.fetch = deps.fetch ?? fetch
    this.retry = deps.retryMs ?? RETRY_MS
    this.sleep = deps.sleep ?? ((ms) => Bun.sleep(ms))
  }

  // ---------------------------------------------------------------- channels

  channels(): ChannelView[] {
    return this.deps.db.select().from(schema.notifyChannels).all().map(view)
  }

  private row(id: number): Channel {
    const c = this.deps.db
      .select()
      .from(schema.notifyChannels)
      .where(eq(schema.notifyChannels.id, id))
      .get()
    if (!c) throw new NotifyError('No such notification channel.')
    return c
  }

  private nameTaken(name: string, except?: number) {
    const other = this.deps.db
      .select({ id: schema.notifyChannels.id })
      .from(schema.notifyChannels)
      .where(eq(schema.notifyChannels.name, name))
      .get()
    return !!other && other.id !== except
  }

  async add(input: ChannelInput): Promise<ChannelView> {
    checkUrl(input.kind, input.url)
    if (this.nameTaken(input.name)) {
      throw new NotifyError(`There's already a channel called ${input.name}.`)
    }
    const row = this.deps.db
      .insert(schema.notifyChannels)
      .values({
        name: input.name,
        kind: input.kind,
        urlSealed: await this.deps.seal(input.url),
        secretSealed: input.secret ? await this.deps.seal(input.secret) : null,
        target: maskUrl(input.kind, input.url),
        events: input.events,
        servers: input.servers,
        enabled: input.enabled,
      })
      .returning()
      .get()
    return view(row)
  }

  async update(id: number, input: ChannelPatch): Promise<ChannelView> {
    const old = this.row(id)
    if (this.nameTaken(input.name, id)) {
      throw new NotifyError(`There's already a channel called ${input.name}.`)
    }
    if (input.kind !== old.kind && !input.url) {
      throw new NotifyError('Enter the address again when changing the kind of channel.')
    }
    const set: Partial<Channel> = {
      name: input.name,
      kind: input.kind,
      events: input.events,
      servers: input.servers,
      enabled: input.enabled,
    }
    if (input.url) {
      checkUrl(input.kind, input.url)
      set.urlSealed = await this.deps.seal(input.url)
      set.target = maskUrl(input.kind, input.url)
      set.lastError = null
      set.lastErrorAt = null
    }
    if (input.secret === null || input.secret === '') set.secretSealed = null
    else if (input.secret) set.secretSealed = await this.deps.seal(input.secret)
    const row = this.deps.db
      .update(schema.notifyChannels)
      .set(set)
      .where(eq(schema.notifyChannels.id, id))
      .returning()
      .get()
    return view(row!)
  }

  remove(id: number): ChannelView {
    const c = this.row(id)
    this.deps.db.delete(schema.notifyChannels).where(eq(schema.notifyChannels.id, id)).run()
    return view(c)
  }

  /** Drops a deleted server from channels that picked it. */
  forgetServer(server: string) {
    for (const c of this.deps.db.select().from(schema.notifyChannels).all()) {
      if (!c.servers.includes(server)) continue
      this.deps.db
        .update(schema.notifyChannels)
        .set({ servers: c.servers.filter((s) => s !== server) })
        .where(eq(schema.notifyChannels.id, c.id))
        .run()
    }
    for (const c of this.deps.db.select().from(schema.userNotifyChannels).all()) {
      if (!c.servers.includes(server)) continue
      this.deps.db
        .update(schema.userNotifyChannels)
        .set({ servers: c.servers.filter((s) => s !== server) })
        .where(eq(schema.userNotifyChannels.id, c.id))
        .run()
    }
    this.deps.db
      .delete(schema.notifyState)
      .where(eq(schema.notifyState.key, `update.content:${server}`))
      .run()
  }

  /** Whether any enabled channel wants this kind of event, so watchers can stay idle. */
  wants(kind: EventKind): boolean {
    const wanted = (c: { events: string[]; enabled: boolean }) =>
      c.enabled && c.events.includes(kind)
    const cols = { events: schema.notifyChannels.events, enabled: schema.notifyChannels.enabled }
    if (this.deps.db.select(cols).from(schema.notifyChannels).all().some(wanted)) return true
    return this.deps.db
      .select({
        events: schema.userNotifyChannels.events,
        enabled: schema.userNotifyChannels.enabled,
      })
      .from(schema.userNotifyChannels)
      .all()
      .some(wanted)
  }

  private async destination(c: Pick<Channel, 'urlSealed' | 'secretSealed'>): Promise<Destination> {
    try {
      return {
        url: await this.deps.unseal(c.urlSealed),
        secret: c.secretSealed ? await this.deps.unseal(c.secretSealed) : null,
      }
    } catch {
      throw new DeliveryError(
        "The stored address can't be read; the app secret may have changed. Edit the channel and enter the address again.",
        null,
        true,
      )
    }
  }

  /**
   * Sends a test message once, straight away, and throws a NotifyError if it fails. Fields
   * left out of an edit (the URL, the secret) come from the saved channel `id`.
   */
  async test(input: ChannelPatch, id?: number): Promise<void> {
    await this.sendTest(input, id === undefined ? undefined : this.row(id), '/system/notifications')
    // A saved channel that works again shouldn't keep showing its old error.
    if (id !== undefined && !input.url) {
      this.deps.db
        .update(schema.notifyChannels)
        .set({ lastSentAt: this.now(), lastError: null, lastErrorAt: null })
        .where(eq(schema.notifyChannels.id, id))
        .run()
    }
  }

  /**
   * Sends a test message once, straight away, and throws a NotifyError if it fails. Fields
   * left out of an edit (the URL, the secret) come from the saved channel `row`.
   */
  private async sendTest(
    input: ChannelPatch,
    row: Pick<Channel, 'kind' | 'urlSealed' | 'secretSealed'> | undefined,
    link: string,
  ): Promise<void> {
    let to: Destination
    if (input.url) {
      checkUrl(input.kind, input.url)
      to = { url: input.url, secret: input.secret || null }
      if (row && input.secret === undefined) {
        // A saved secret only goes back where it came from: the same kind of channel at the
        // same site. Anything else has to be typed in again.
        const saved = await this.destination(row)
        if (saved.secret) {
          if (row.kind !== input.kind || !sameOrigin(saved.url, input.url)) {
            throw new NotifyError('Enter the secret again when sending to a new address.')
          }
          to.secret = saved.secret
        }
      }
    } else if (row) {
      if (row.kind !== input.kind) {
        throw new NotifyError('Enter the address again when changing the kind of channel.')
      }
      const saved = await this.destination(row)
      to = {
        url: saved.url,
        secret: input.secret === undefined ? saved.secret : input.secret || null,
      }
    } else {
      throw new NotifyError('Enter the address first.')
    }
    const msg = this.message({
      kind: 'test',
      title: 'Test message from Flytower',
      detail: `If you can read this, “${input.name}” is set up. You'll hear about the events you ticked.`,
      severity: 'info',
      link,
    })
    try {
      await SENDERS[input.kind](msg, to, this.fetch)
    } catch (err) {
      throw new NotifyError(err instanceof Error ? err.message : String(err))
    }
  }

  // ---------------------------------------------------------------- a person's own channels

  /**
   * A person's own address must be a public https one. Anyone signed in can add one, so it
   * mustn't reach the box itself or its private network (Caddy's admin port, say).
   */
  private async checkPersonalUrl(kind: ChannelKind, url: string) {
    checkUrl(kind, url)
    if (kind === 'discord') return // Already pinned to discord.com.
    const u = new URL(url)
    if (u.protocol !== 'https:') throw new NotifyError('The address should start with https://.')
    const host = u.hostname.replace(/^\[|\]$/g, '')
    const refuse = () => {
      throw new NotifyError('That address is on a private network. Use a public ntfy server.')
    }
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) refuse()
    let addresses: string[]
    if (isIP(host)) addresses = [host]
    else {
      try {
        addresses = await (this.deps.resolve ?? defaultResolve)(host)
      } catch {
        throw new NotifyError(`Couldn't find ${host}. Check the address.`)
      }
    }
    if (!addresses.length || addresses.some(isLocalAddress)) refuse()
  }

  /** A person's own channels. */
  personalChannels(userId: number): ChannelView[] {
    return this.deps.db
      .select()
      .from(schema.userNotifyChannels)
      .where(eq(schema.userNotifyChannels.userId, userId))
      .all()
      .map(view)
  }

  /** One of this person's channels; someone else's is "no such channel", so ids don't leak. */
  private personalRow(userId: number, id: number): PersonalChannel {
    const c = this.deps.db
      .select()
      .from(schema.userNotifyChannels)
      .where(
        and(eq(schema.userNotifyChannels.id, id), eq(schema.userNotifyChannels.userId, userId)),
      )
      .get()
    if (!c) throw new NotifyError('No such notification channel.')
    return c
  }

  private personalNameTaken(userId: number, name: string, except?: number) {
    const other = this.deps.db
      .select({ id: schema.userNotifyChannels.id })
      .from(schema.userNotifyChannels)
      .where(
        and(eq(schema.userNotifyChannels.userId, userId), eq(schema.userNotifyChannels.name, name)),
      )
      .get()
    return !!other && other.id !== except
  }

  /** Keeps only the events and servers this person may hear about. */
  private personalScope(userId: number, input: { events: EventKind[]; servers: string[] }) {
    const access = this.deps.accessOf?.(userId)
    if (!access) throw new NotifyError('Sign in again.')
    return {
      events: [...new Set(input.events)].filter((k) => canHear(access, k)),
      servers: [...new Set(input.servers)].filter((s) => canHear(access, 'server.started', s)),
    }
  }

  async addPersonal(userId: number, input: PersonalInput): Promise<ChannelView> {
    await this.checkPersonalUrl(input.kind, input.url)
    if (this.personalNameTaken(userId, input.name)) {
      throw new NotifyError(`You already have a channel called ${input.name}.`)
    }
    if (this.personalChannels(userId).length >= PERSONAL_LIMIT) {
      throw new NotifyError(`You can have up to ${PERSONAL_LIMIT}. Remove one first.`)
    }
    const row = this.deps.db
      .insert(schema.userNotifyChannels)
      .values({
        userId,
        name: input.name,
        kind: input.kind,
        urlSealed: await this.deps.seal(input.url),
        secretSealed:
          input.secret && input.kind === 'ntfy' ? await this.deps.seal(input.secret) : null,
        target: maskUrl(input.kind, input.url),
        ...this.personalScope(userId, input),
        enabled: input.enabled,
      })
      .returning()
      .get()
    return view(row)
  }

  async updatePersonal(userId: number, id: number, input: PersonalPatch): Promise<ChannelView> {
    const old = this.personalRow(userId, id)
    if (this.personalNameTaken(userId, input.name, id)) {
      throw new NotifyError(`You already have a channel called ${input.name}.`)
    }
    if (input.kind !== old.kind && !input.url) {
      throw new NotifyError('Enter the address again when changing the kind of channel.')
    }
    const set: Partial<PersonalChannel> = {
      name: input.name,
      kind: input.kind,
      ...this.personalScope(userId, input),
      enabled: input.enabled,
    }
    if (input.url) {
      await this.checkPersonalUrl(input.kind, input.url)
      set.urlSealed = await this.deps.seal(input.url)
      set.target = maskUrl(input.kind, input.url)
      set.lastError = null
      set.lastErrorAt = null
    }
    if (input.kind !== 'ntfy' || input.secret === null || input.secret === '') {
      set.secretSealed = null
    } else if (input.secret) set.secretSealed = await this.deps.seal(input.secret)
    const row = this.deps.db
      .update(schema.userNotifyChannels)
      .set(set)
      .where(eq(schema.userNotifyChannels.id, id))
      .returning()
      .get()
    return view(row!)
  }

  removePersonal(userId: number, id: number): ChannelView {
    const c = this.personalRow(userId, id)
    this.deps.db.delete(schema.userNotifyChannels).where(eq(schema.userNotifyChannels.id, id)).run()
    return view(c)
  }

  /** Sends a test to one of this person's channels, or to an address they're adding. */
  async testPersonal(userId: number, input: PersonalPatch, id?: number): Promise<void> {
    const saved = id === undefined ? undefined : this.personalRow(userId, id)
    // Check the address that will really be used: a saved name can turn private later.
    const url = input.url ?? (saved && (await this.destination(saved)).url)
    if (url) await this.checkPersonalUrl(input.kind, url)
    await this.sendTest(input, saved, '/account#notifications')
    if (saved && !input.url) {
      this.deps.db
        .update(schema.userNotifyChannels)
        .set({ lastSentAt: this.now(), lastError: null, lastErrorAt: null })
        .where(eq(schema.userNotifyChannels.id, saved.id))
        .run()
    }
  }

  // ---------------------------------------------------------------- events

  /**
   * Sends an event to every channel that wants it, unless the same problem was sent within
   * its quiet period. Never throws; delivery happens in the background.
   */
  notify(e: NotifyEvent) {
    try {
      if (e.kind !== 'test' && QUIET_MS[e.kind] !== undefined) {
        const key = stateKey(e.kind, e.server)
        const state = this.state(key)
        const quiet = QUIET_MS[e.kind]!
        const nowMs = this.now().getTime()
        if (state && state.open && nowMs - state.sentAt.getTime() < quiet) return
        this.setState(key, { sentAt: this.now(), open: true })
      }
      this.dispatch(e)
    } catch (err) {
      console.error('[flytower] notification failed', err)
    }
  }

  /** Sends a "back to normal" message if this problem was reported and hasn't cleared. */
  resolve(e: NotifyEvent & { kind: EventKind }) {
    try {
      const key = stateKey(e.kind, e.server)
      if (!this.state(key)?.open) return
      this.setState(key, { sentAt: this.now(), open: false })
      this.dispatch({ ...e, severity: 'ok' })
    } catch (err) {
      console.error('[flytower] notification failed', err)
    }
  }

  /**
   * Sends an update notice once per new set of versions. `offer` is what's on offer, like
   * "1.1.0"; the same offer isn't sent twice, and an empty one forgets the last.
   */
  offer(e: NotifyEvent & { kind: 'update.flytower' }, offer: string) {
    try {
      const key = stateKey(e.kind, e.server)
      const state = this.state(key)
      if ((state?.value ?? '') === offer) return
      this.setState(key, { sentAt: this.now(), open: false, value: offer })
      if (offer) this.dispatch(e)
    } catch (err) {
      console.error('[flytower] notification failed', err)
    }
  }

  /**
   * Sends an update notice for what's newly on offer. `items` is everything on offer now,
   * one stable key each, like "Lithium → 0.19". Only items not on offer at the last check
   * make a notice, and `build` writes it from those, so an update that waits to be applied
   * is announced once, however many others come and go around it. An item that goes away
   * (applied, say) and comes back is announced again.
   */
  offerEach(
    kind: 'update.content',
    server: string,
    items: string[],
    build: (fresh: string[]) => NotifyEvent & { kind: 'update.content' },
  ) {
    try {
      const key = stateKey(kind, server)
      const known = new Set(readOffered(this.state(key)?.value ?? ''))
      const now = [...new Set(items)].sort()
      const fresh = now.filter((i) => !known.has(i))
      if (!fresh.length && now.length === known.size) return
      this.setState(key, { sentAt: this.now(), open: false, value: JSON.stringify(now) })
      if (fresh.length) this.dispatch(build(fresh))
    } catch (err) {
      console.error('[flytower] notification failed', err)
    }
  }

  /**
   * Warns at 85% and 95% full, once each, and says when it's back below 80%. Kept per
   * machine; this machine's state was once kept under `disk.full:*`, which still counts.
   */
  disk(usedMb: number, totalMb: number, machine = 'local') {
    if (!(totalMb > 0)) return
    const pct = (usedMb / totalMb) * 100
    const key = `disk.full:${machine}`
    const state = this.state(key) ?? (machine === 'local' ? this.state('disk.full:*') : null)
    const warned = state?.open ? Number(state.value) || 0 : 0
    const level = [...DISK_LEVELS].reverse().find((l) => pct >= l) ?? 0
    const free = formatMb(totalMb - usedMb)
    const detail = `${Math.round(pct)}% of the disk is used, with ${free} free. Old backups, exports and archived servers are the usual culprits.`
    if (level > warned) {
      this.setState(key, { sentAt: this.now(), open: true, value: String(level) })
      this.dispatch({
        kind: 'disk.full',
        title: `The disk is ${level}% full`,
        detail,
        severity: level >= 95 ? 'critical' : 'warning',
        link: '/system',
      })
    } else if (warned && pct < DISK_CLEAR) {
      this.setState(key, { sentAt: this.now(), open: false, value: null })
      this.dispatch({
        kind: 'disk.full',
        title: 'Disk space is back to normal',
        detail: `${Math.round(pct)}% of the disk is used, with ${free} free.`,
        severity: 'ok',
        link: '/system',
      })
    } else if (warned >= 95 && pct < 92) {
      // Allow a second 95% warning if it dips well below and climbs again.
      this.setState(key, { sentAt: state!.sentAt, open: true, value: '85' })
    }
  }

  /** Resolves when every delivery started so far has finished. For tests and shutdown. */
  async idle(): Promise<void> {
    while (this.chains.size) await Promise.all([...this.chains.values()])
  }

  // ---------------------------------------------------------------- delivery

  private message(e: NotifyEvent): Message {
    const origin = this.deps.origin()?.replace(/\/$/, '') ?? null
    const brand = this.deps.brand?.()
    return {
      ...e,
      id: crypto.randomUUID(),
      at: this.now(),
      serverDisplayName: e.server ? (this.deps.displayName(e.server) ?? e.server) : null,
      url: origin && e.link ? `${origin}${e.link}` : null,
      ...(brand && {
        from: {
          name: brand.name,
          avatarUrl: origin && brand.pngLogo ? `${origin}${brand.pngLogo}` : null,
        },
      }),
    }
  }

  private dispatch(e: NotifyEvent) {
    const wanted = (c: { enabled: boolean; events: string[]; servers: string[] }) =>
      c.enabled &&
      c.events.includes(e.kind) &&
      (!e.server || c.servers.length === 0 || c.servers.includes(e.server))
    const system = this.deps.db.select().from(schema.notifyChannels).all().filter(wanted)
    const personal = this.personalFor(e, wanted)
    const names = [
      ...system.map((c) => c.name),
      ...(personal.length ? [`${personal.length} personal`] : []),
    ]
    const where = e.server ? ` (${e.server})` : ''
    console.log(
      `[flytower] notification "${e.title}"${where}: ${names.length ? `sending to ${names.join(', ')}` : 'no channel wants it'}`,
    )
    if (!names.length) return
    const msg = this.message(e)
    for (const ref of [
      ...system.map((c) => ({ personal: false, id: c.id })),
      ...personal.map((c) => ({ personal: true, id: c.id })),
    ]) {
      const key = `${ref.personal ? 'personal' : 'system'}:${ref.id}`
      const prev = this.chains.get(key) ?? Promise.resolve()
      const next = prev.then(() => this.deliver(ref, msg))
      this.chains.set(key, next)
      void next.finally(() => {
        if (this.chains.get(key) === next) this.chains.delete(key)
      })
    }
  }

  /** People's own channels that want this event, if their owner may hear about it now. */
  private personalFor(e: NotifyEvent, wanted: (c: PersonalChannel) => boolean): PersonalChannel[] {
    if (e.kind === 'test' || !this.deps.accessOf) return []
    const kind = e.kind
    const rows = this.deps.db.select().from(schema.userNotifyChannels).all().filter(wanted)
    const access = new Map<number, Access | null>()
    return rows.filter((c) => {
      if (!access.has(c.userId)) access.set(c.userId, this.deps.accessOf!(c.userId))
      const a = access.get(c.userId)
      return !!a && canHear(a, kind, e.server)
    })
  }

  /** A channel as delivery needs it, re-read so edits and removals count. */
  private channelFor(ref: ChannelRef) {
    const { db } = this.deps
    if (!ref.personal) {
      return db
        .select()
        .from(schema.notifyChannels)
        .where(eq(schema.notifyChannels.id, ref.id))
        .get()
    }
    return db
      .select()
      .from(schema.userNotifyChannels)
      .where(eq(schema.userNotifyChannels.id, ref.id))
      .get()
  }

  private record(
    ref: ChannelRef,
    set: Pick<Partial<Channel>, 'lastSentAt' | 'lastError' | 'lastErrorAt'>,
  ) {
    const { db } = this.deps
    if (ref.personal) {
      db.update(schema.userNotifyChannels)
        .set(set)
        .where(eq(schema.userNotifyChannels.id, ref.id))
        .run()
    } else {
      db.update(schema.notifyChannels).set(set).where(eq(schema.notifyChannels.id, ref.id)).run()
    }
  }

  private async deliver(ref: ChannelRef, msg: Message): Promise<void> {
    let last: unknown
    for (let attempt = 0; attempt <= this.retry.length; attempt++) {
      // Re-read each time: the channel may have been edited or removed meanwhile.
      const c = this.channelFor(ref)
      if (!c || !c.enabled) return
      try {
        const to = await this.destination(c)
        if (ref.personal) {
          // Checked again: a name can come to point somewhere private after it was saved.
          await this.checkPersonalUrl(c.kind, to.url).catch((err: Error) => {
            throw new DeliveryError(err.message, null, true)
          })
        }
        await SENDERS[c.kind](msg, to, this.fetch)
        this.record(ref, { lastSentAt: this.now(), lastError: null, lastErrorAt: null })
        return
      } catch (err) {
        last = err
        const d = err instanceof DeliveryError ? err : null
        if (d?.permanent || attempt === this.retry.length) break
        const wait = Math.max(this.retry[attempt]!, Math.min(d?.retryAfterMs ?? 0, 300_000))
        await this.sleep(wait)
      }
    }
    const message = last instanceof Error ? last.message : String(last)
    console.error(
      `[flytower] couldn't send "${msg.title}" to ${ref.personal ? 'personal ' : ''}notification channel ${ref.id}: ${message}`,
    )
    this.record(ref, { lastError: message.slice(0, 300), lastErrorAt: this.now() })
  }

  // ---------------------------------------------------------------- state

  private state(key: string) {
    return this.deps.db
      .select()
      .from(schema.notifyState)
      .where(eq(schema.notifyState.key, key))
      .get()
  }

  private setState(key: string, v: { sentAt: Date; open: boolean; value?: string | null }) {
    this.deps.db
      .insert(schema.notifyState)
      .values({ key, ...v })
      .onConflictDoUpdate({ target: schema.notifyState.key, set: v })
      .run()
  }
}

async function defaultResolve(host: string): Promise<string[]> {
  return (await lookup(host, { all: true })).map((a) => a.address)
}

/**
 * What `offerEach` stored: a JSON list of keys. Before 1.6 the whole list was kept as
 * "Label: from → to" lines, which are read as "Label → to".
 */
function readOffered(value: string): string[] {
  if (value.startsWith('[')) {
    try {
      const list: unknown = JSON.parse(value)
      if (Array.isArray(list)) return list.filter((k): k is string => typeof k === 'string')
    } catch {
      // Not ours; read it as the old format.
    }
  }
  return value
    .split('\n')
    .filter(Boolean)
    .map((line) => line.replace(/^(.*): .* → (.*)$/, '$1 → $2'))
}

export function stateKey(kind: EventKind, server?: string | null) {
  return `${kind}:${server ?? '*'}`
}

function formatMb(mb: number) {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return false
  }
}
