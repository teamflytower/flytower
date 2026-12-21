import type { H3Event } from 'h3'
import { normaliseEmail, sameOrigin } from './newsletter'

// The checks every sign-up form on the site makes before handing an address to the platform:
// rate, origin, size, honeypot and Turnstile. Never log the address or the body: Worker logs are
// kept by Cloudflare.

export interface SignUpEnv {
  /** "true" on pull request previews, which have no LISTS binding. */
  PREVIEW?: string
  NEWSLETTER_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> }
  TURNSTILE_SECRET?: { get(): Promise<string> }
  LISTS?: {
    subscribe(input: { list: string; email: string; consentVersion: string }): Promise<unknown>
    waitlistOpen(): Promise<boolean>
    joinWaitlist(input: {
      email: string
      interests: string[]
      consentVersion: string
    }): Promise<unknown>
  }
}

const MAX_BODY = 2048
// Cloudflare's always-pass test secret, used only in `nuxt dev` where there is no real one.
const DEV_TURNSTILE_SECRET = '1x0000000000000000000000000000000AA'

export const refuse = (statusCode: number, code: string) =>
  createError({ statusCode, statusMessage: code, data: { code } })

export const signUpEnv = (event: H3Event) => (event.context.cloudflare?.env ?? {}) as SignUpEnv

/** `nuxt dev` and pull request previews: accept the form and store nothing. */
export const storesNothing = (env: SignUpEnv) => import.meta.dev || env.PREVIEW === 'true'

/**
 * Runs the checks and returns the cleaned address and the rest of the body, or null for a bot that
 * filled the honeypot (which should get the normal reply so it learns nothing).
 */
export async function checkSignUp(event: H3Event) {
  const env = signUpEnv(event)
  const ip = getRequestHeader(event, 'cf-connecting-ip') ?? ''

  // One limit for every form: at most five tries a minute from one address.
  if (env.NEWSLETTER_LIMITER && !(await env.NEWSLETTER_LIMITER.limit({ key: ip })).success)
    throw refuse(429, 'slow_down')

  if (!sameOrigin(getRequestHeader(event, 'origin'), getRequestURL(event)))
    throw refuse(403, 'origin')
  if (!getRequestHeader(event, 'content-type')?.startsWith('application/json'))
    throw refuse(415, 'json_only')
  if (Number(getRequestHeader(event, 'content-length') ?? MAX_BODY + 1) > MAX_BODY)
    throw refuse(413, 'too_large')

  const body = await readBody<Record<string, unknown>>(event).catch(() => null)
  if (!body || typeof body !== 'object') throw refuse(400, 'bad_body')

  // The honeypot: a field hidden from people.
  if (typeof body.website === 'string' && body.website !== '') return null

  const email = normaliseEmail(body.email)
  if (!email) throw refuse(400, 'bad_email')

  const secret = env.TURNSTILE_SECRET
    ? await env.TURNSTILE_SECRET.get()
    : import.meta.dev
      ? DEV_TURNSTILE_SECRET
      : ''
  if (!secret) throw refuse(503, 'unavailable')
  if (typeof body.turnstile !== 'string' || !(await turnstileOk(secret, body.turnstile, ip)))
    throw refuse(400, 'bot_check')

  return { env, email, body }
}

async function turnstileOk(secret: string, response: string, ip: string): Promise<boolean> {
  if (!response || response.length > 2048) return false
  const form = new FormData()
  form.append('secret', secret)
  form.append('response', response)
  if (ip) form.append('remoteip', ip)
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: form,
  }).catch(() => null)
  if (!res?.ok) return false
  const outcome = (await res.json().catch(() => null)) as { success?: boolean } | null
  return outcome?.success === true
}
