import { describe, expect, test } from 'bun:test'
import { browserClock, formatAt, isTimeZone, type DateTimePrefs } from '../shared/date-time'

const at = '2026-12-09T23:48:05Z'
const prefs = (p: Partial<DateTimePrefs>): DateTimePrefs => ({
  clock: '24h',
  dateOrder: 'dmy',
  timeZone: 'Europe/London',
  ...p,
})

describe('formatAt', () => {
  test('day first, 24-hour', () => {
    const p = prefs({})
    expect(formatAt(at, 'dateTime', p)).toBe('9 Dec 2026, 23:48')
    expect(formatAt(at, 'dateTimeSeconds', p)).toBe('9 Dec 2026, 23:48:05')
    expect(formatAt(at, 'date', p)).toBe('9 Dec 2026')
    expect(formatAt(at, 'time', p)).toBe('23:48')
    expect(formatAt(at, 'dayTime', p)).toBe('Wed 9 Dec, 23:48')
    expect(formatAt(at, 'weekdayTime', p)).toBe('Wed 23:48')
  })

  test('month first, 12-hour', () => {
    const p = prefs({ dateOrder: 'mdy', clock: '12h' })
    expect(formatAt(at, 'dateTime', p)).toBe('Dec 9, 2026, 11:48 PM')
    expect(formatAt(at, 'time', p)).toBe('11:48 PM')
    expect(formatAt(at, 'dayTime', p)).toBe('Wed, Dec 9, 11:48 PM')
  })

  test('a 12-hour clock drops the leading zero', () => {
    expect(formatAt('2026-12-09T08:05:00Z', 'time', prefs({ clock: '12h' }))).toBe('8:05 am')
    expect(formatAt('2026-12-09T08:05:00Z', 'time', prefs({}))).toBe('08:05')
  })

  test('year first is ISO', () => {
    const p = prefs({ dateOrder: 'ymd' })
    expect(formatAt(at, 'date', p)).toBe('2026-12-09')
    expect(formatAt(at, 'dateTime', p)).toBe('2026-12-09 23:48')
    expect(formatAt(at, 'dayTime', p)).toBe('Wed 2026-12-09 23:48')
  })

  test('the chosen time zone moves the day too', () => {
    expect(formatAt(at, 'dateTime', prefs({ timeZone: 'Asia/Tokyo' }))).toBe('10 Dec 2026, 08:48')
    expect(formatAt(at, 'date', prefs({ timeZone: 'Asia/Tokyo', dateOrder: 'ymd' }))).toBe(
      '2026-12-10',
    )
    expect(formatAt(at, 'time', prefs({ timeZone: 'America/New_York' }))).toBe('18:48')
  })

  test("a forced date order keeps the browser's clock when the clock follows the browser", () => {
    const styles = ['dateTime', 'dateTimeSeconds', 'time', 'dayTime', 'weekdayTime'] as const
    for (const dateOrder of ['dmy', 'mdy', 'ymd'] as const)
      for (const style of styles)
        expect(formatAt(at, style, prefs({ dateOrder, clock: 'auto' }))).toBe(
          formatAt(at, style, prefs({ dateOrder, clock: browserClock() })),
        )
  })

  test("a zone this runtime doesn't know falls back instead of throwing", () => {
    const unknown = prefs({ timeZone: 'Mars/Olympus' })
    const browser = prefs({ timeZone: null })
    expect(formatAt(at, 'dateTime', unknown)).toBe(formatAt(at, 'dateTime', browser))
    expect(formatAt(at, 'date', { ...unknown, dateOrder: 'ymd' })).toBe(
      formatAt(at, 'date', { ...browser, dateOrder: 'ymd' }),
    )
  })

  test('takes numbers and dates, and gives nothing for a bad date', () => {
    const p = prefs({})
    expect(formatAt(Date.parse(at), 'time', p)).toBe('23:48')
    expect(formatAt(new Date(at), 'time', p)).toBe('23:48')
    expect(formatAt('not a date', 'time', p)).toBe('')
  })
})

test('isTimeZone', () => {
  expect(isTimeZone('Europe/London')).toBe(true)
  expect(isTimeZone('UTC')).toBe(true)
  expect(isTimeZone('Mars/Olympus')).toBe(false)
})
