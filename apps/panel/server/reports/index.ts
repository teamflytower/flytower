/**
 * Sending reports from the panel (#410): to Flytower's intake, and the GitHub search that
 * shows similar open issues while someone types. Both run on the panel's server, so the
 * browser never talks to another site (the panel's CSP keeps it to its own origin).
 */
import { z } from 'zod'
import {
  BODY_MAX,
  SCREENSHOT_BYTES,
  SCREENSHOT_MAX,
  SCREENSHOT_TYPES,
  TEXT_MAX,
  TITLE_MAX,
  searchWords,
  type SimilarIssue,
} from '../../shared/feedback'

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

export class ReportError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

const Screenshot = z.object({
  type: z.enum(SCREENSHOT_TYPES),
  // Plain base64: 2 MB decoded is a little under 2.8 million characters.
  data: z
    .string()
    .max(Math.ceil(SCREENSHOT_BYTES / 3) * 4)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/, 'Screenshots must be base64.'),
})

/** What the form sends to `POST /api/feedback/send`. */
export const SendBody = z.object({
  kind: z.enum(['bug', 'idea']),
  title: z.string().trim().min(1, 'Give it a title.').max(TITLE_MAX),
  text: z.string().trim().min(1, 'Say what happened, or what your idea is.').max(TEXT_MAX),
  page: z.string().max(500).default(''),
  diagnostics: z.string().max(BODY_MAX).default(''),
  replyTo: z.email('That email address doesn’t look right.').max(254).optional().or(z.literal('')),
  screenshots: z.array(Screenshot).max(SCREENSHOT_MAX).default([]),
})
export type SendBody = z.infer<typeof SendBody>

/** The decoded size of a base64 string. */
export function base64Bytes(data: string): number {
  const pad = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  return (data.length / 4) * 3 - pad
}

/** Whether the bytes really are the image type claimed. */
export function looksLike(type: (typeof SCREENSHOT_TYPES)[number], data: string): boolean {
  const head = Buffer.from(data.slice(0, 16), 'base64')
  if (type === 'image/png') {
    return head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  }
  return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff
}

/**
 * Sends a report to Flytower's intake and returns its reference, like FB-1234. Checks what
 * the intake would refuse first, so the person hears why straight away.
 */
export async function sendReport(
  body: SendBody,
  ctx: { url: string; version: string; installId: string; fetch?: Fetch },
): Promise<string> {
  for (const s of body.screenshots) {
    if (base64Bytes(s.data) > SCREENSHOT_BYTES) {
      throw new ReportError('Each screenshot can be up to 2 MB.', 413)
    }
    if (!looksLike(s.type, s.data)) {
      throw new ReportError('Screenshots must be PNG or JPEG images.', 400)
    }
  }
  const payload = {
    kind: body.kind,
    title: body.title,
    text: body.text,
    page: body.page,
    version: ctx.version,
    diagnostics: body.diagnostics,
    ...(body.replyTo ? { replyTo: body.replyTo } : {}),
    installId: ctx.installId,
  }
  if (new TextEncoder().encode(JSON.stringify(payload)).length > BODY_MAX) {
    throw new ReportError(
      'The report is too long to send. Switch off a diagnostics section or shorten it.',
      413,
    )
  }
  let res: Response
  try {
    res = await (ctx.fetch ?? fetch)(ctx.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': `Flytower/${ctx.version}` },
      body: JSON.stringify({
        ...payload,
        ...(body.screenshots.length ? { screenshots: body.screenshots } : {}),
      }),
      signal: AbortSignal.timeout(30_000),
    })
  } catch {
    throw new ReportError(
      "Couldn't reach Flytower. Check this machine can reach the internet, or open it on GitHub instead.",
      502,
    )
  }
  const answer = (await res.json().catch(() => null)) as {
    reference?: unknown
    message?: unknown
  } | null
  if (res.status === 201 && typeof answer?.reference === 'string') {
    return answer.reference.slice(0, 40)
  }
  const message =
    typeof answer?.message === 'string' && answer.message
      ? answer.message.slice(0, 300)
      : `Flytower couldn't take the report (${res.status}). Try again later, or open it on GitHub instead.`
  // Keep the intake's own status for what the person did; anything else is the far end's fault.
  throw new ReportError(message, [400, 413, 429].includes(res.status) ? res.status : 502)
}

/** Ten minutes, as the plan says: the same few words are searched again and again as people type. */
export const SIMILAR_TTL_MS = 10 * 60_000

/**
 * Open issues on GitHub that look like what someone's writing, cached for ten minutes per
 * search. Any failure (GitHub's own rate limit, no internet) is simply no suggestions.
 */
export class SimilarIssues {
  private cache = new Map<string, { at: number; issues: SimilarIssue[] }>()

  constructor(private deps: { fetch?: Fetch; now?: () => number; api?: string } = {}) {}

  /** The cache key for `text` in `repo`, or null when there's nothing worth searching for. */
  static key(repo: string, text: string): string | null {
    const words = searchWords(text)
    return words.length ? `${repo} ${words.join(' ')}` : null
  }

  /** Whether `find` would answer from the cache, without asking GitHub. */
  cached(repo: string, text: string): boolean {
    const key = SimilarIssues.key(repo, text)
    const hit = key && this.cache.get(key)
    return !!hit && this.now() - hit.at < SIMILAR_TTL_MS
  }

  async find(repo: string, text: string): Promise<SimilarIssue[]> {
    const key = SimilarIssues.key(repo, text)
    if (!key) return []
    const now = this.now()
    const hit = this.cache.get(key)
    if (hit && now - hit.at < SIMILAR_TTL_MS) return hit.issues
    const issues = await this.search(repo, searchWords(text))
    if (issues) {
      this.sweep(now)
      this.cache.set(key, { at: now, issues })
    }
    return issues ?? []
  }

  private now() {
    return (this.deps.now ?? Date.now)()
  }

  private sweep(now: number) {
    for (const [k, v] of this.cache) if (now - v.at >= SIMILAR_TTL_MS) this.cache.delete(k)
    // A hard cap, so a stream of odd searches can't grow it for ten minutes.
    while (this.cache.size >= 500) this.cache.delete(this.cache.keys().next().value!)
  }

  private async search(repo: string, words: string[]): Promise<SimilarIssue[] | null> {
    // Titles with any of the words, best match first: all of them at once rarely finds anything.
    const q = `repo:${repo} is:issue is:open in:title ${words.join(' OR ')}`
    const api = this.deps.api ?? 'https://api.github.com'
    try {
      const res = await (this.deps.fetch ?? fetch)(
        `${api}/search/issues?${new URLSearchParams({ q, per_page: '5' })}`,
        {
          headers: {
            accept: 'application/vnd.github+json',
            'user-agent': 'Flytower',
            'x-github-api-version': '2022-11-28',
          },
          signal: AbortSignal.timeout(10_000),
        },
      )
      if (!res.ok) return null
      const data = (await res.json()) as {
        items?: { number?: unknown; title?: unknown; html_url?: unknown }[]
      }
      return (data.items ?? [])
        .filter(
          (i): i is { number: number; title: string; html_url: string } =>
            typeof i.number === 'number' &&
            typeof i.title === 'string' &&
            typeof i.html_url === 'string' &&
            i.html_url.startsWith('https://github.com/'),
        )
        .slice(0, 5)
        .map((i) => ({ number: i.number, title: i.title.slice(0, 200), url: i.html_url }))
    } catch {
      return null
    }
  }
}
