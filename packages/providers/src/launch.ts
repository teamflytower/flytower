import type { LoaderId } from './loaders.ts'
import { neoforgeLaunch } from './neoforge.ts'
import { QUILT_KEEP, QUILT_LAUNCH } from './quilt.ts'

/**
 * How a server of this loader and version starts, the `LAUNCH` line in its env file: what the
 * loader's installer would give, worked out without asking anyone. For putting an earlier
 * start line back when an apply fails.
 */
export function launchFor(loader: LoaderId, version: string | null): string {
  if (loader === 'neoforge' && version) return neoforgeLaunch(version)
  if (loader === 'quilt') return QUILT_LAUNCH
  return '-jar server.jar'
}

/**
 * The files a loader's installer leaves in a server's folder, which go when the server moves
 * to another loader. A plain server jar unpacks its own libraries on start, so none for it.
 */
export function installedFiles(loader: LoaderId): string[] {
  if (loader === 'neoforge') return ['libraries']
  if (loader === 'quilt') return [...QUILT_KEEP]
  return []
}
