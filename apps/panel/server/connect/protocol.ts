/**
 * The messages between a panel and Flytower Connect, Flytower's optional online services. The
 * panel only ever reads typed data from Connect and checks it like any other input: nothing
 * Connect sends can run a command here.
 */
import { z } from 'zod'

/** Who access tokens and box assertions are for. */
export const AUDIENCE = 'flytower-connect'
export const ASSERTION_SECONDS = 60
export const SESSION_PROTOCOL = 1

export const PING_TEXT = '{"type":"ping"}'
export const PONG_TEXT = '{"type":"pong"}'
export const PING_INTERVAL_SECONDS = 30

/** Why Connect closed a session. The close code is 4000 plus the index here. */
export const SESSION_CLOSE_REASONS = [
  'unlinked',
  'reauth-missed',
  'replaced',
  'superseded',
  'protocol',
] as const
export type SessionCloseReason = (typeof SESSION_CLOSE_REASONS)[number]

/** What this box may use. Unknown keys are dropped, so Connect can add some without a release. */
export const entitlementsSchema = z
  .object({
    hostnames: z.number().int().min(0).optional(),
    backup_gb: z.number().int().min(0).optional(),
    uptime_interval: z.number().int().min(60).optional(),
  })
  .strip()
export type Entitlements = z.infer<typeof entitlementsSchema>

export const linkStartedSchema = z.object({
  deviceCode: z.string(),
  userCode: z.string(),
  verificationUrl: z.string().url(),
  expiresAt: z.number(),
})
export type LinkStarted = z.infer<typeof linkStartedSchema>

export const linkOutcomeSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending') }),
  z.object({
    status: z.literal('approved'),
    boxId: z.string(),
    name: z.string(),
    recovered: z.boolean(),
  }),
  z.object({ status: z.literal('denied') }),
  z.object({ status: z.literal('expired') }),
])
export type LinkOutcome = z.infer<typeof linkOutcomeSchema>

export const accessTokenSchema = z.object({
  accessToken: z.string(),
  expiresAt: z.number(),
  boxId: z.string(),
  names: z.array(z.string()),
})
export type AccessToken = z.infer<typeof accessTokenSchema>

export const dnsChangeSchema = z.object({
  action: z.enum(['created', 'updated', 'removed']),
  type: z.enum(['A', 'AAAA', 'SRV', 'TXT']),
  name: z.string(),
  content: z.string(),
})

/** Messages from Connect. Types the panel doesn't know are ignored. */
export const sessionServerMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hello'),
    protocol: z.literal(SESSION_PROTOCOL),
    boxId: z.string(),
    names: z.array(z.string()),
    /** The full hostnames for `names`, where Connect sends them. */
    hostnames: z.array(z.string()).optional(),
    entitlements: entitlementsSchema,
    reauthBy: z.number().int(),
  }),
  z.object({ type: z.literal('entitlements'), entitlements: entitlementsSchema }),
  z.object({
    type: z.literal('names'),
    names: z.array(z.string()),
    hostnames: z.array(z.string()).optional(),
  }),
  z.object({ type: z.literal('reauth-ok'), reauthBy: z.number().int() }),
  z.object({ type: z.literal('error'), message: z.string() }),
  z.object({ type: z.literal('closing'), reason: z.enum(SESSION_CLOSE_REASONS) }),
  z.object({ type: z.literal('dns'), changes: z.array(dnsChangeSchema) }),
])
export type SessionServerMessage = z.infer<typeof sessionServerMessageSchema>

/** Short-lived S3 keys for managed backups. */
export const bucketAccessSchema = z.object({
  accessKeyId: z.string(),
  secretAccessKey: z.string(),
  sessionToken: z.string(),
  endpoint: z.string().url(),
  region: z.string(),
  bucket: z.string(),
  expiresAt: z.number(),
})
export type BucketAccess = z.infer<typeof bucketAccessSchema>

// Keys and signatures (Ed25519, compact JWS), WebCrypto only.

export function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url')
}

/** The box's own key pair. The private half never leaves the machine. */
export interface BoxKey {
  /** base64url raw public key. */
  publicKey: string
  /** base64url PKCS8 private key. */
  privateKey: string
}

export async function generateBoxKey(): Promise<BoxKey> {
  const kp = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair
  return {
    publicKey: base64url(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))),
    privateKey: base64url(new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey))),
  }
}

export async function signJws(
  privateKey: string,
  typ: string,
  claims: Record<string, unknown>,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'pkcs8',
    Buffer.from(privateKey, 'base64url'),
    { name: 'Ed25519' },
    false,
    ['sign'],
  )
  const enc = new TextEncoder()
  const header = base64url(enc.encode(JSON.stringify({ alg: 'EdDSA', typ })))
  const payload = base64url(enc.encode(JSON.stringify(claims)))
  const sig = await crypto.subtle.sign('Ed25519', key, enc.encode(`${header}.${payload}`))
  return `${header}.${payload}.${base64url(new Uint8Array(sig))}`
}

/** Letters and digits that can't be mistaken for each other, and no vowels. */
const CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ23456789'

/** A recovery code such as KXWD-7RPM-2BQF-ZT9H-MCND: 100 bits, kept in the recovery kit. */
export function generateRecoveryCode(): string {
  let code = ''
  while (code.length < 20) {
    for (const b of crypto.getRandomValues(new Uint8Array(32))) {
      if (b < 252 && code.length < 20) code += CODE_ALPHABET[b % 28]
    }
  }
  return code.match(/.{4}/g)!.join('-')
}

/** The hash Connect keeps of a recovery code, however it was typed. */
export async function hashRecoveryCode(code: string): Promise<string> {
  const plain = code.toUpperCase().replace(/[\s-]/g, '')
  return new Bun.CryptoHasher('sha256').update(plain).digest('hex')
}
