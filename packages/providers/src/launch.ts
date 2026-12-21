import type { LoaderId } from './loaders.ts'
import { neoforgeLaunch } from './neoforge.ts'

/**
 * How a server of this loader and version starts, the `LAUNCH` line in its env file: what the
 * loader's installer would give, worked out without asking anyone. For putting an earlier
 * start line back when an apply fails.
 */
export function launchFor(loader: LoaderId, version: string | null): string {
  if (loader === 'neoforge' && version) return neoforgeLaunch(version)
  return '-jar server.jar'
}
