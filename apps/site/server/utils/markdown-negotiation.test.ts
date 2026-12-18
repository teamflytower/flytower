import { describe, expect, test } from 'bun:test'
import { prefersMarkdown } from './markdown-negotiation'

describe('prefersMarkdown', () => {
  test('agents asking for Markdown get it', () => {
    expect(prefersMarkdown('text/markdown')).toBe(true)
    expect(prefersMarkdown('text/markdown, text/html;q=0.9')).toBe(true)
    expect(prefersMarkdown('text/markdown, */*')).toBe(true)
    expect(prefersMarkdown('TEXT/MARKDOWN; charset=utf-8')).toBe(true)
  })

  test('browsers and everything else get HTML', () => {
    expect(prefersMarkdown(undefined)).toBe(false)
    expect(prefersMarkdown('*/*')).toBe(false)
    expect(prefersMarkdown('text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8')).toBe(
      false,
    )
    expect(prefersMarkdown('text/html, text/markdown;q=0.5')).toBe(false)
    expect(prefersMarkdown('text/markdown;q=0')).toBe(false)
  })
})
