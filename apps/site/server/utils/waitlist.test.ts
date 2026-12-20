import { describe, expect, test } from 'bun:test'
import { WAITLIST_CONSENT, WAITLIST_CONSENT_VERSION, cleanInterests } from './waitlist'

describe('cleanInterests', () => {
  test('keeps known services once, in the form order', () => {
    expect(cleanInterests(['uptime', 'hostnames', 'uptime'])).toEqual(['hostnames', 'uptime'])
  })
  test('treats nothing ticked, or no field, as no preference', () => {
    expect(cleanInterests([])).toEqual([])
    expect(cleanInterests(undefined)).toEqual([])
  })
  test('refuses unknown services and anything that is not a list', () => {
    expect(cleanInterests(['coffee'])).toBeNull()
    expect(cleanInterests('uptime')).toBeNull()
    expect(cleanInterests([1])).toBeNull()
    expect(cleanInterests(Array(11).fill('uptime'))).toBeNull()
  })
})

test('the current consent wording exists', () => {
  expect(WAITLIST_CONSENT[WAITLIST_CONSENT_VERSION]).toBeTruthy()
})
