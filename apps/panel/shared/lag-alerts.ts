/** When to tell people a server is lagging (#422). Needs flytower-probe. */
import { z } from 'zod'

export interface LagAlerts {
  /** Whether to watch for lag at all. */
  on: boolean
  /** Lagging: the slowest 1 in 20 ticks over the last minute take longer than this. */
  tickMs: number
  /** A freeze: a single tick takes this long or longer. */
  spikeMs: number
}

export const LAG_DEFAULTS: LagAlerts = { on: true, tickMs: 50, spikeMs: 1000 }

/** The probe reports ticks of 100 ms or more one by one, so a freeze can't be shorter. */
export const LagAlertsInput = z
  .object({
    on: z.boolean(),
    tickMs: z.number().int().min(20).max(1000),
    spikeMs: z.number().int().min(100).max(60_000),
  })
  .strict()

/** A server's stored setting, or the defaults when it was never set. */
export function lagAlertsOf(stored: Partial<LagAlerts> | null | undefined): LagAlerts {
  return { ...LAG_DEFAULTS, ...stored }
}
