export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export interface VersionEntry {
  id: string
  stable: boolean
}

/** md5 only where a source publishes nothing better (Purpur): it catches a broken download. */
export type HashAlgorithm = 'md5' | 'sha1' | 'sha256' | 'sha512'

export interface ExpectedHash {
  algorithm: HashAlgorithm
  value: string
}

/** Exactly what to download for a server, and the Java it needs. */
export interface ResolvedServer {
  url: string
  /** Null when the source publishes none (Fabric); the lockfile pins it on first download. */
  hash: ExpectedHash | null
  javaMajor: number
  loaderVersion: string | null
  /**
   * Set when `url` is the loader's installer rather than the server (NeoForge, Quilt). The
   * agent runs `java -jar installer.jar <args>` once in an empty folder; `keep` is what to
   * move from there into the server folder, and `launch` is how the server then starts.
   */
  install?: ServerInstall
}

export interface ServerInstall {
  args: string[]
  /** Top-level files and folders the installer makes that the server needs. */
  keep: string[]
  /** The start line after the JVM's flags, like `@libraries/…/unix_args.txt`. */
  launch: string
}

import type { LoaderId } from './loaders.ts'

export { LOADER_IDS, type LoaderId } from './loaders.ts'

export interface LoaderProvider {
  id: LoaderId
  name: string
  /** Minecraft versions this loader supports, newest first. */
  minecraftVersions(opts?: { includeSnapshots?: boolean }): Promise<VersionEntry[]>
  /** Loader versions for one Minecraft version, newest first (empty for vanilla). */
  loaderVersions(mc: string): Promise<VersionEntry[]>
  /** `loader` may be a version or 'latest-stable' (the default). */
  resolve(mc: string, loader?: string): Promise<ResolvedServer>
}

export class ProviderError extends Error {
  override name = 'ProviderError'
}

/** The source couldn't be reached, was busy or answered with an error: try again later. */
export class SourceDown extends ProviderError {
  override name = 'SourceDown'
}
