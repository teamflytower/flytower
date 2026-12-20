import { describe, expect, it } from 'bun:test'
import { describeError } from '../app/utils/report-errors'
import { contentPage } from '../app/utils/server-actions'
import { describeAudit } from '../shared/utils/audit'

describe('offering to report an error', () => {
  it('offers unexpected errors, one line long', () => {
    expect(describeError(new TypeError('x is undefined\n  at foo'))).toBe('x is undefined')
    expect(describeError({ statusCode: 500, message: 'Internal error' })).toBe('Internal error')
    expect(describeError('Script error.')).toBe('Script error.')
  })

  it('leaves out what the server meant and what was cancelled', () => {
    expect(describeError({ statusCode: 403, message: 'Not allowed' })).toBeNull()
    expect(describeError({ status: 404, message: 'No such server.' })).toBeNull()
    expect(describeError(Object.assign(new Error('aborted'), { name: 'AbortError' }))).toBeNull()
    expect(describeError(new Error('ResizeObserver loop limit exceeded'))).toBeNull()
    expect(describeError(null)).toBeNull()
  })
})

describe('reporting a crash to a mod first', () => {
  it('links Modrinth and Hangar pages', () => {
    expect(contentPage({ source: 'modrinth', slug: 'lithium' })).toBe(
      'https://modrinth.com/project/lithium',
    )
    // As the Hangar provider locks it: the project's slug alone, and its download address.
    const locked = {
      source: 'hangar',
      slug: 'ViaVersion',
      url: 'https://hangarcdn.papermc.io/plugins/ViaVersion/ViaVersion/versions/5.2.1/PAPER/ViaVersion-5.2.1.jar',
    }
    expect(contentPage(locked)).toBe('https://hangar.papermc.io/ViaVersion/ViaVersion')
    expect(contentPage({ ...locked, url: 'https://example.com/ViaVersion.jar' })).toBeNull()
    expect(contentPage({ source: 'hangar', slug: 'ViaVersion' })).toBeNull()
    expect(contentPage({ source: 'url', slug: 'x' })).toBeNull()
  })
})

describe('the reporting switch', () => {
  it('reads well in Activity', () => {
    expect(describeAudit('feedback.offered', null, { offered: false })).toBe(
      'Switched off reporting to Flytower and GitHub; people can still tell an admin',
    )
    expect(describeAudit('feedback.offered', null, { offered: true })).toBe(
      'Switched on reporting to Flytower and GitHub',
    )
  })
})
