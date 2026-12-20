import { describe, expect, it } from 'bun:test'
import { openDb, schema } from '../server/db'
import { sealer } from '../server/backups/offsite'
import { NotifyService } from '../server/notify'
import {
  ReportError,
  SendBody,
  SimilarIssues,
  base64Bytes,
  looksLike,
  sendReport,
} from '../server/reports'
import {
  GITHUB_URL_MAX,
  githubIssueUrl,
  joinDiagnostics,
  reportText,
  searchWords,
  validRepo,
  type ReportDraft,
} from '../shared/feedback'
import { canHear, personalOnly } from '../shared/notify'
import { describeAudit, auditKind } from '../shared/utils/audit'
import type { Access } from '../shared/permissions'

const draft = (over: Partial<ReportDraft> = {}): ReportDraft => ({
  kind: 'bug',
  title: 'Backups page won’t load',
  text: 'It spins for ever.',
  page: '/servers/survival/backups',
  version: '1.6.0',
  diagnostics: '',
  ...over,
})

describe('report text and links', () => {
  it('joins only the sections that are on and have something in them', () => {
    expect(
      joinDiagnostics([
        { title: 'About Flytower', text: 'Flytower 1.6.0\n', on: true },
        { title: 'Content list', text: 'Lithium', on: false },
        { title: 'This page', text: '  ', on: true },
      ]),
    ).toBe('## About Flytower\n\nFlytower 1.6.0')
  })

  it('writes plain text with the version, page and diagnostics', () => {
    expect(reportText(draft({ diagnostics: '## About\n\nx' }))).toBe(
      'Something broke: Backups page won’t load\n\nIt spins for ever.\n\nFlytower 1.6.0, on /servers/survival/backups\n\n# Diagnostics\n\n## About\n\nx',
    )
  })

  it('fills the bug form by its field ids', () => {
    const { url, clipboard } = githubIssueUrl(
      'teamflytower/flytower',
      draft({ diagnostics: 'abc' }),
    )
    const u = new URL(url)
    expect(u.origin + u.pathname).toBe('https://github.com/teamflytower/flytower/issues/new')
    expect(u.searchParams.get('template')).toBe('bug.yml')
    expect(u.searchParams.get('title')).toBe('Backups page won’t load')
    expect(u.searchParams.get('version')).toBe('1.6.0')
    expect(u.searchParams.get('what')).toBe('It spins for ever.\n\nOn /servers/survival/backups')
    expect(u.searchParams.get('diagnostics')).toBe('abc')
    expect(clipboard).toBeNull()
  })

  it('fills the idea form', () => {
    const u = new URL(githubIssueUrl('a/b', draft({ kind: 'idea', page: '' })).url)
    expect(u.searchParams.get('template')).toBe('idea.yml')
    expect(u.searchParams.get('idea')).toBe('It spins for ever.')
    expect(u.searchParams.has('what')).toBe(false)
  })

  it('leaves long diagnostics for the clipboard', () => {
    const { url, clipboard } = githubIssueUrl(
      'a/b',
      draft({ diagnostics: 'x'.repeat(GITHUB_URL_MAX) }),
    )
    expect(clipboard).toEqual({ text: 'x'.repeat(GITHUB_URL_MAX), what: 'diagnostics' })
    expect(url.length).toBeLessThan(GITHUB_URL_MAX)
    expect(new URL(url).searchParams.get('diagnostics')).toBe('Pasted below from the clipboard.')
  })

  it('moves a long description to the clipboard too, so the link always fits', () => {
    for (const diagnostics of ['', 'short diagnostics']) {
      const d = draft({ text: 'é'.repeat(15_000), diagnostics })
      const { url, clipboard } = githubIssueUrl('a/b', d)
      expect(url.length).toBeLessThanOrEqual(GITHUB_URL_MAX)
      expect(new URL(url).searchParams.get('what')).toBe('Pasted below from the clipboard.')
      expect(new URL(url).searchParams.has('diagnostics')).toBe(false)
      expect(clipboard).toEqual({ text: reportText(d), what: 'report' })
    }
  })

  it('searches with plain words only, so nothing becomes a qualifier', () => {
    expect(searchWords('repo:evil/x is:closed Backups — WON’T load!! load')).toEqual([
      'repo',
      'evil',
      'closed',
      'backups',
      'load',
    ])
    expect(searchWords('a b')).toEqual([])
  })

  it('accepts only owner/name repos', () => {
    expect(validRepo('teamflytower/flytower')).toBe('teamflytower/flytower')
    expect(validRepo('a/b/c')).toBeNull()
    expect(validRepo('../x')).toBeNull()
  })
})

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString(
  'base64',
)
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]).toString('base64')

describe('sending to Flytower', () => {
  const body = (over: Record<string, unknown> = {}) =>
    SendBody.parse({ kind: 'bug', title: 'T', text: 'Body', page: '/', ...over })

  function intake(status: number, answer: unknown) {
    const calls: { url: string; init: RequestInit }[] = []
    const fetch = async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init })
      return Response.json(answer, { status })
    }
    return { calls, fetch }
  }

  it('posts the agreed shape and returns the reference', async () => {
    const { calls, fetch } = intake(201, { reference: 'FB-1001' })
    const ref = await sendReport(
      body({ replyTo: 'me@example.com', screenshots: [{ type: 'image/png', data: PNG }] }),
      { url: 'https://intake.test/v1/feedback', version: '1.6.0', installId: 'abc-123-def', fetch },
    )
    expect(ref).toBe('FB-1001')
    expect(calls[0]!.url).toBe('https://intake.test/v1/feedback')
    const sent = JSON.parse(String(calls[0]!.init.body))
    expect(sent).toEqual({
      kind: 'bug',
      title: 'T',
      text: 'Body',
      page: '/',
      version: '1.6.0',
      diagnostics: '',
      replyTo: 'me@example.com',
      installId: 'abc-123-def',
      screenshots: [{ type: 'image/png', data: PNG }],
    })
    expect((calls[0]!.init.headers as Record<string, string>)['user-agent']).toBe('Flytower/1.6.0')
  })

  it('leaves out an empty reply address and no screenshots', async () => {
    const { calls, fetch } = intake(201, { reference: 'FB-1002' })
    await sendReport(body({ replyTo: '' }), {
      url: 'u',
      version: 'v',
      installId: 'abcdefgh',
      fetch,
    })
    const sent = JSON.parse(String(calls[0]!.init.body))
    expect('replyTo' in sent).toBe(false)
    expect('screenshots' in sent).toBe(false)
  })

  it('passes on the intake’s own message and status', async () => {
    const { fetch } = intake(429, { message: 'Five a day, please.' })
    const err = await sendReport(body(), { url: 'u', version: 'v', installId: 'abcdefgh', fetch })
      .then(() => null)
      .catch((e: ReportError) => e)
    expect(err).toBeInstanceOf(ReportError)
    expect(err!.message).toBe('Five a day, please.')
    expect(err!.status).toBe(429)
  })

  it('turns anything else into a 502 with a plain message', async () => {
    const { fetch } = intake(500, 'oops')
    const err = await sendReport(body(), { url: 'u', version: 'v', installId: 'abcdefgh', fetch })
      .then(() => null)
      .catch((e: ReportError) => e)
    expect(err!.status).toBe(502)
    expect(err!.message).toContain('(500)')
  })

  it('refuses screenshots that aren’t what they say', async () => {
    const { calls, fetch } = intake(201, { reference: 'x' })
    const err = await sendReport(body({ screenshots: [{ type: 'image/png', data: JPEG }] }), {
      url: 'u',
      version: 'v',
      installId: 'abcdefgh',
      fetch,
    }).catch((e: ReportError) => e)
    expect((err as ReportError).status).toBe(400)
    expect(calls).toHaveLength(0)
    expect(looksLike('image/jpeg', JPEG)).toBe(true)
  })

  it('refuses a report too long to send', async () => {
    const { fetch } = intake(201, { reference: 'x' })
    const err = await sendReport(
      body({ text: 'x'.repeat(20_000), diagnostics: 'y'.repeat(60_000) }),
      { url: 'u', version: 'v', installId: 'abcdefgh', fetch },
    ).catch((e: ReportError) => e)
    expect((err as ReportError).status).toBe(413)
  })

  it('counts base64 bytes', () => {
    expect(base64Bytes(Buffer.alloc(10).toString('base64'))).toBe(10)
    expect(base64Bytes(Buffer.alloc(9).toString('base64'))).toBe(9)
  })

  it('checks the body', () => {
    expect(() => body({ title: '  ' })).toThrow()
    expect(() => body({ replyTo: 'not an email' })).toThrow()
    expect(() => body({ screenshots: Array(4).fill({ type: 'image/png', data: PNG }) })).toThrow()
  })
})

describe('similar issues', () => {
  function github(items: unknown[], status = 200) {
    let calls = 0
    let lastUrl = ''
    const fetch = async (url: string) => {
      calls++
      lastUrl = url
      return Response.json({ items }, { status })
    }
    return { fetch, count: () => calls, last: () => lastUrl }
  }

  it('searches open issues in the repo and caches for ten minutes', async () => {
    let now = 0
    const gh = github([
      { number: 7, title: 'Backups spin', html_url: 'https://github.com/a/b/issues/7' },
      { number: 8, title: 'Bad', html_url: 'https://evil.example/8' },
    ])
    const s = new SimilarIssues({ fetch: gh.fetch, now: () => now })
    expect(await s.find('a/b', 'Backups won’t load')).toEqual([
      { number: 7, title: 'Backups spin', url: 'https://github.com/a/b/issues/7' },
    ])
    const q = new URL(gh.last()).searchParams.get('q')
    expect(q).toBe('repo:a/b is:issue is:open in:title backups OR load')
    expect(s.cached('a/b', 'backups WON’T load')).toBe(true)
    await s.find('a/b', 'backups WON’T load')
    expect(gh.count()).toBe(1)
    now = 10 * 60_000
    expect(s.cached('a/b', 'Backups won’t load')).toBe(false)
    await s.find('a/b', 'Backups won’t load')
    expect(gh.count()).toBe(2)
  })

  it('is quiet when GitHub says no, and asks again next time', async () => {
    const gh = github([], 403)
    const s = new SimilarIssues({ fetch: gh.fetch })
    expect(await s.find('a/b', 'something broke')).toEqual([])
    expect(s.cached('a/b', 'something broke')).toBe(false)
    expect(await s.find('a/b', 'x')).toEqual([])
    expect(gh.count()).toBe(1)
  })
})

describe('telling an admin', () => {
  it('only reaches people who may send reports, and only on their own channels', async () => {
    const db = openDb(':memory:')
    const admin = db.insert(schema.users).values({ name: 'Ada' }).returning().get().id
    const viewer = db.insert(schema.users).values({ name: 'Vic' }).returning().get().id
    const access = new Map<number, Access>([
      [admin, { all: ['server.view', 'system.feedback'], servers: {} }],
      [viewer, { all: [], servers: { survival: ['server.view'] } }],
    ])
    const sent: string[] = []
    const seal = sealer(async () => 'ab'.repeat(32))
    const svc = new NotifyService({
      db,
      seal: seal.seal,
      unseal: seal.unseal,
      origin: () => 'https://panel.example.com',
      displayName: () => null,
      retryMs: [],
      sleep: async () => {},
      accessOf: (id) => access.get(id) ?? null,
      fetch: async (url) => {
        sent.push(url)
        return new Response(null, { status: 204 })
      },
    })
    const channel = (url: string) => ({
      name: 'Mine',
      kind: 'discord' as const,
      url,
      events: ['feedback.told' as const],
      servers: [],
      enabled: true,
    })
    await svc.addPersonal(admin, channel('https://discord.com/api/webhooks/1/admin'))
    // The viewer can't pick it, so it's dropped from their channel.
    const theirs = await svc.addPersonal(viewer, channel('https://discord.com/api/webhooks/2/vic'))
    expect(theirs.events).toEqual([])
    // A shared channel never carries it.
    await svc.add(channel('https://discord.com/api/webhooks/3/shared'))

    const reached = svc.tell({
      kind: 'feedback.told',
      title: 'Vic told admins about a problem: Map is blank',
      severity: 'warning',
    })
    await svc.idle()
    expect(reached).toBe(1)
    expect(sent).toEqual(['https://discord.com/api/webhooks/1/admin'])
  })

  it('is personal only and needs system.feedback', () => {
    expect(personalOnly('feedback.told')).toBe(true)
    expect(personalOnly('server.crashed')).toBe(false)
    expect(canHear({ all: ['system.feedback'], servers: {} }, 'feedback.told')).toBe(true)
    expect(canHear({ all: ['activity.all'], servers: {} }, 'feedback.told')).toBe(false)
  })

  it('reads well in Activity', () => {
    expect(auditKind('feedback.sent')).toBe('system')
    expect(
      describeAudit('feedback.sent', null, { kind: 'bug', title: 'Map', reference: 'FB-1001' }),
    ).toBe('Sent a bug report to Flytower: “Map” (FB-1001)')
    expect(describeAudit('feedback.told', null, { kind: 'idea', title: 'Dark map' })).toBe(
      'Told admins about an idea: “Dark map”',
    )
  })
})
