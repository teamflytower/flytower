/**
 * flytower-probe (#421): a Java agent that times every tick. It hooks the game by Mojang's own
 * names, which every loader uses from Minecraft 26.1, and needs Java 25's class file API.
 */

/** Whether a server can load the probe: Minecraft 26.1 or later, on Java 25 or later. */
export function probeFits(mcVersion: string, javaMajor: number): boolean {
  const m = /^(\d+)\.(\d+)/.exec(mcVersion)
  if (!m || javaMajor < 25) return false
  const [major, minor] = [Number(m[1]), Number(m[2])]
  return major > 26 || (major === 26 && minor >= 1)
}
