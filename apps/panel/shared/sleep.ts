/**
 * Sleep when empty (#385): a server nobody is on stops after a while, and the hostname router
 * starts it again when a player tries to join.
 */
import { z } from 'zod'
import { formatDuration, parseDuration } from './schedules'

export const MIN_SLEEP_MINUTES = 5
export const MAX_SLEEP_MINUTES = 24 * 60

/** "15m" or "1h" to whole minutes, or null if it isn't one in range. */
export function sleepMinutes(after: string): number | null {
  const seconds = parseDuration(after)
  if (seconds === null || seconds % 60 !== 0) return null
  const minutes = seconds / 60
  return minutes >= MIN_SLEEP_MINUTES && minutes <= MAX_SLEEP_MINUTES ? minutes : null
}

/** Minutes the way a spec writes them: 15 is "15m", 60 is "1h". */
export const sleepAfterText = (minutes: number) => formatDuration(minutes * 60)

export const SleepSettings = z
  .object({
    after: z
      .string()
      .trim()
      .refine((v) => sleepMinutes(v) !== null, 'Write it like "15m" or "1h", from 5m to 24h.')
      .describe('How long the server stays up with nobody on, like "15m".'),
  })
  .strict()
export type SleepSettings = z.output<typeof SleepSettings>

/** The choices the settings page offers, in minutes. */
export const SLEEP_CHOICES = [5, 10, 15, 30, 60, 120] as const
