import { DEFAULT_DATE_TIME, formatAt, type DateTimePrefs, type When } from '#shared/date-time'

/**
 * The signed-in person's date and time choices (#142). The default layout fills it from auth
 * state; anything that formats through the helpers below shows again when it changes.
 */
export const dateTimePrefs = shallowRef<DateTimePrefs>(DEFAULT_DATE_TIME)

/** The browser's own zone, for "follow my browser". */
export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

/** The zone times show in: the person's choice, or the browser's. */
export const personTimeZone = () => dateTimePrefs.value.timeZone ?? browserTimeZone()

/** Date and time the way the person chose: "9 Dec 2026, 23:48". */
export const formatDateTime = (at: When) => formatAt(at, 'dateTime', dateTimePrefs.value)

/** Just the date: "9 Dec 2026". */
export const formatDate = (at: When) => formatAt(at, 'date', dateTimePrefs.value)

/** Just the time: "23:48". */
export const formatTime = (at: When) => formatAt(at, 'time', dateTimePrefs.value)

/** With seconds: "9 Dec 2026, 23:48:05". */
export const formatDateTimeSeconds = (at: When) =>
  formatAt(at, 'dateTimeSeconds', dateTimePrefs.value)

/** An upcoming run, where the year goes without saying: "Wed 9 Dec, 23:48". */
export const formatDayTime = (at: When) => formatAt(at, 'dayTime', dateTimePrefs.value)

/** A point on a chart: "Wed 23:48". */
export const formatWeekdayTime = (at: When) => formatAt(at, 'weekdayTime', dateTimePrefs.value)
