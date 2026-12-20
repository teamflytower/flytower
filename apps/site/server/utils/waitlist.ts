// Waitlist helpers. Kept free of Nuxt and Cloudflare imports so `bun test` can run them.

/** The services someone can tick, in the order the form shows them. Keys match the platform's. */
export const WAITLIST_SERVICES = {
  hostnames: 'Hostnames for your servers',
  backups: 'Off-site backups',
  uptime: 'Uptime checks and alerts',
  discord: 'A Discord bot for your servers',
} as const

export type WaitlistService = keyof typeof WAITLIST_SERVICES

/**
 * The words shown above the Join button, by version. Each sign-up stores the version it saw, so
 * change the wording by adding a new entry, never by editing an old one.
 */
export const WAITLIST_CONSENT = {
  'site-2026-12-20':
    "We'll only email you about the waitlist, and every email has a link to leave. Unconfirmed sign-ups are deleted after a week.",
} as const
export const WAITLIST_CONSENT_VERSION: keyof typeof WAITLIST_CONSENT = 'site-2026-12-20'

/** Keeps the services we know, each once, in the form's order. Anything else is a bad request. */
export function cleanInterests(input: unknown): WaitlistService[] | null {
  if (input === undefined) return []
  if (!Array.isArray(input) || input.length > 10) return null
  const known = Object.keys(WAITLIST_SERVICES) as WaitlistService[]
  if (!input.every((s) => typeof s === 'string' && (known as string[]).includes(s))) return null
  return known.filter((s) => input.includes(s))
}
