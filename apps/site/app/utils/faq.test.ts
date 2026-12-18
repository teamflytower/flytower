import { describe, expect, test } from 'bun:test'
import { faqEntries } from './faq'

describe('faqEntries', () => {
  test('pairs each ## question with the blocks after it', () => {
    const body = {
      value: [
        ['h1', {}, 'Questions and answers'],
        ['p', {}, 'Before the first question.'],
        ['h2', { id: 'is-it-free' }, 'Is it ', ['em', {}, 'free'], '?'],
        ['p', {}, 'Yes, under the ', ['a', { href: '/licence' }, 'AGPL-3.0'], '.'],
        ['ul', {}, ['li', {}, 'No ads.'], ['li', {}, 'No telemetry.']],
        ['h2', { id: 'empty' }, 'Nothing follows'],
      ],
    }
    expect(faqEntries(body)).toEqual([
      { question: 'Is it free?', answer: 'Yes, under the AGPL-3.0.\n\nNo ads. No telemetry.' },
    ])
  })

  test('turns a table into one sentence per row, without the header', () => {
    const body = {
      value: [
        ['h2', {}, 'What does it cost?'],
        [
          'table',
          {},
          ['thead', {}, ['tr', {}, ['th', {}, 'Plan'], ['th', {}, 'Price']]],
          [
            'tbody',
            {},
            ['tr', {}, ['td', {}, 'Small'], ['td', {}, '€4']],
            ['tr', {}, ['td', {}, 'Large'], ['td', {}, ['code', {}, '$48']]],
          ],
        ],
      ],
    }
    expect(faqEntries(body)).toEqual([
      { question: 'What does it cost?', answer: 'Small, €4. Large, $48.' },
    ])
  })

  test('copes with a missing body', () => {
    expect(faqEntries(undefined)).toEqual([])
  })
})
