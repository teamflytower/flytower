/**
 * How each person wants dates and times shown (#142), and the one formatter that follows it.
 * Pure: the app passes the signed-in person's choices, tests pass their own.
 */

export const CLOCKS = ['auto', '24h', '12h'] as const
export const DATE_ORDERS = ['auto', 'dmy', 'mdy', 'ymd'] as const
export type Clock = (typeof CLOCKS)[number]
export type DateOrder = (typeof DATE_ORDERS)[number]

export interface DateTimePrefs {
  /** 24-hour or 12-hour, or whatever the browser's language uses. */
  clock: Clock
  /** Day first (9 Dec 2026), month first (Dec 9, 2026), year first (2026-12-09), or the browser's. */
  dateOrder: DateOrder
  /** An IANA zone such as Europe/London, or null to use the browser's. */
  timeZone: string | null
}

export const DEFAULT_DATE_TIME: DateTimePrefs = { clock: 'auto', dateOrder: 'auto', timeZone: null }

/**
 * The shapes the panel shows:
 * - `dateTime` "9 Dec 2026, 23:48"; `dateTimeSeconds` adds seconds
 * - `date` "9 Dec 2026"; `time` "23:48"
 * - `dayTime` "Wed 9 Dec, 23:48" (upcoming runs, where the year goes without saying)
 * - `weekdayTime` "Wed 23:48" (charts)
 */
export type DateTimeStyle =
  | 'dateTime'
  | 'dateTimeSeconds'
  | 'date'
  | 'time'
  | 'dayTime'
  | 'weekdayTime'

export type When = string | number | Date

/** True when the runtime knows this IANA zone. */
export function isTimeZone(zone: string) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone })
    return true
  } catch {
    return false
  }
}

// A saved zone is checked by the server, but each browser checks it again with its own data.
const knownZones = new Map<string, boolean>()
function usableZone(zone: string | null) {
  if (!zone) return undefined
  let ok = knownZones.get(zone)
  if (ok === undefined) knownZones.set(zone, (ok = isTimeZone(zone)))
  return ok ? zone : undefined
}

/** The clock the browser's own language uses. */
export function browserClock(): Exclude<Clock, 'auto'> {
  const cycle = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hourCycle
  return cycle === 'h11' || cycle === 'h12' ? '12h' : '24h'
}

const LOCALES: Record<DateOrder, string | undefined> = {
  auto: undefined,
  dmy: 'en-GB',
  mdy: 'en-US',
  // Only the time part uses a locale; the date is built from parts.
  ymd: undefined,
}

function base(prefs: DateTimePrefs): Intl.DateTimeFormatOptions {
  const o: Intl.DateTimeFormatOptions = {}
  if (prefs.clock !== 'auto') o.hourCycle = prefs.clock === '24h' ? 'h23' : 'h12'
  // A zone this browser doesn't know falls back to the browser's, rather than breaking every date.
  const zone = usableZone(prefs.timeZone)
  if (zone) o.timeZone = zone
  return o
}

function isoDate(d: Date, o: Intl.DateTimeFormatOptions) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: o.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

/** Formats a moment the way the person chose. Invalid dates come back as an empty string. */
export function formatAt(
  at: When,
  style: DateTimeStyle = 'dateTime',
  prefs: DateTimePrefs = DEFAULT_DATE_TIME,
): string {
  const d = at instanceof Date ? at : new Date(at)
  if (Number.isNaN(d.getTime())) return ''
  // A forced date order brings its locale's clock with it (en-GB 24-hour, en-US 12-hour), so
  // "Automatic" is pinned to the browser's own clock there.
  if (prefs.clock === 'auto' && prefs.dateOrder !== 'auto')
    prefs = { ...prefs, clock: browserClock() }
  const o = base(prefs)
  const locale = LOCALES[prefs.dateOrder]
  // Hours without a leading zero on a 12-hour clock ("6:48 pm", not "06:48 pm").
  const hour = prefs.clock === '24h' ? ('2-digit' as const) : ('numeric' as const)
  const time = (seconds = false) =>
    prefs.clock === 'auto'
      ? d.toLocaleTimeString(locale, { ...o, timeStyle: seconds ? 'medium' : 'short' })
      : d.toLocaleTimeString(locale, {
          ...o,
          hour,
          minute: '2-digit',
          ...(seconds ? { second: '2-digit' as const } : {}),
        })

  if (style === 'time') return time()
  if (style === 'weekdayTime')
    return d.toLocaleString(locale, { ...o, weekday: 'short', hour, minute: '2-digit' })

  if (prefs.dateOrder === 'ymd') {
    const date = isoDate(d, o)
    if (style === 'date') return date
    if (style === 'dayTime') {
      const day = d.toLocaleDateString('en-GB', { timeZone: o.timeZone, weekday: 'short' })
      return `${day} ${date} ${time()}`
    }
    return `${date} ${time(style === 'dateTimeSeconds')}`
  }

  if (style === 'date') return d.toLocaleDateString(locale, { ...o, dateStyle: 'medium' })
  if (style === 'dayTime')
    return d.toLocaleString(locale, {
      ...o,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour,
      minute: '2-digit',
    })

  const seconds = style === 'dateTimeSeconds'
  // A chosen clock can't be mixed with dateStyle without odd hours, so the parts are joined.
  if (prefs.clock !== 'auto')
    return `${d.toLocaleDateString(locale, { ...o, dateStyle: 'medium' })}, ${time(seconds)}`
  return d.toLocaleString(locale, {
    ...o,
    dateStyle: 'medium',
    timeStyle: seconds ? 'medium' : 'short',
  })
}
