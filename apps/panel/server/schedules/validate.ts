import { itemCron, MIN_TRIM_GAP_MS, type ScheduleItem } from '../../shared/schedules'
import { nextRun } from './timers'

/** How many runs ahead a trim's spacing is checked: enough to catch "every Monday and Tuesday". */
const TRIM_RUNS_CHECKED = 32

/**
 * Problems Zod can't see: unknown time zones, cron expressions Bun can't read, and trims set to
 * run more than once a day.
 */
export function scheduleProblems(
  items: ScheduleItem[],
  timezone?: string,
  now: number = Date.now(),
): { path: (string | number)[]; message: string }[] {
  const out: { path: (string | number)[]; message: string }[] = []
  let zoneOk = true
  if (timezone !== undefined) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: timezone })
    } catch {
      zoneOk = false
      out.push({ path: ['timezone'], message: `Unknown time zone ${timezone}.` })
    }
  }
  for (const [i, item] of items.entries()) {
    const key = 'restart' in item ? 'restart' : 'trim' in item ? 'trim' : 'cron'
    const cron = itemCron(item)
    try {
      nextRun(cron, 'UTC')
    } catch (err) {
      out.push({ path: ['schedules', i, key], message: (err as Error).message })
      continue
    }
    if ('trim' in item && tooOften(cron, zoneOk ? (timezone ?? 'UTC') : 'UTC', now)) {
      out.push({
        path: ['schedules', i, key],
        message: 'A trim can run at most once a day. Try once a week or once a month.',
      })
    }
  }
  return out
}

/** Whether any two of the next runs are closer than a day (less an hour for summer time). */
export function tooOften(cron: string, tz: string, now: number): boolean {
  let prev = nextRun(cron, tz, now)
  for (let i = 0; prev && i < TRIM_RUNS_CHECKED; i++) {
    const next = nextRun(cron, tz, prev.getTime() + 1000)
    if (next && next.getTime() - prev.getTime() < MIN_TRIM_GAP_MS) return true
    prev = next
  }
  return false
}
