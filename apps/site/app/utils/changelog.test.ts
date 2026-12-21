import { describe, expect, test } from 'bun:test'
import { groupByMonth, wavesOf, waveName } from './changelog'

const issue = (n: number) => `([#${n}](https://github.com/teamflytower/flytower/issues/${n}))`
const pull = (n: number) => `([#${n}](https://github.com/teamflytower/flytower/pull/${n}))`

describe('waveName', () => {
  test('drops an old version prefix', () => {
    expect(waveName('1.6.0 Everyday tools')).toBe('Everyday tools')
    expect(waveName('Many machines')).toBe('Many machines')
  })
})

describe('wavesOf', () => {
  const milestones = new Map([
    [1, '1.6.0 Everyday tools'],
    [2, 'Everyday tools'],
    [3, 'Many machines'],
    [4, 'Future'],
  ])
  test('most-linked wave first, each item counted once, Future left out', () => {
    const body = [issue(3), pull(1), issue(2), issue(1), issue(4), issue(99)].join('\n')
    expect(wavesOf(body, milestones)).toEqual(['Everyday tools', 'Many machines'])
  })
  test('links to other repositories are ignored', () => {
    expect(wavesOf('[Paper#3](https://github.com/PaperMC/Paper/issues/3)', milestones)).toEqual([])
  })
  test('nothing linked, no waves', () => {
    expect(wavesOf('Fixes.', milestones)).toEqual([])
  })
})

describe('groupByMonth', () => {
  test('newest month first, by UTC date', () => {
    const groups = groupByMonth([
      { version: '1.4.3', date: '2026-11-13T10:00:00Z' },
      { version: '2027.1.1', date: '2027-01-01T00:30:00Z' },
      { version: '2026.12.1', date: '2026-12-21T10:00:00Z' },
      { version: '2026.12.2', date: '2026-12-31T23:30:00Z' },
    ])
    expect(groups.map((g) => g.label)).toEqual(['January 2027', 'December 2026', 'November 2026'])
    expect(groups[1]!.releases.map((r) => r.version)).toEqual(['2026.12.2', '2026.12.1'])
  })
})
