/**
 * Loaders made by running an installer (NeoForge, Quilt): the panel downloads and checks the
 * installer, then the agent runs it once as the server's own user in a sandbox
 * (`server.install`), inside `<server>/.flytower-staging/install`. What it makes is moved into
 * the server folder by whoever asked: a new server, or apply when the version changes.
 */
import { chmod, lstat, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { downloadVerified, type Fetch, type ResolvedServer } from '@flytower/providers'
import type { AgentCall } from '../jobs/runner'

export const STAGING = '.flytower-staging'
/** Where the agent runs installers; the agent names the same folder. */
export const INSTALL_DIR = join(STAGING, 'install')
const INSTALLER = 'installer.jar'

/**
 * Runs the server's installer and returns the folder its files are in. The staging folder
 * may already exist (apply makes it); both are made group-writable, since the installer runs
 * as the server's user, which shares the panel's group.
 */
export async function runInstaller(input: {
  name: string
  dir: string
  resolved: ResolvedServer
  fetch: Fetch
  agent: AgentCall
}): Promise<string> {
  const { name, dir, resolved, fetch, agent } = input
  const install = resolved.install
  if (!install) throw new Error(`${name}'s loader has no installer`)
  const staging = join(dir, STAGING)
  const folder = join(dir, INSTALL_DIR)
  await mkdir(staging, { recursive: true })
  await chmod(staging, 0o2770)
  await rm(folder, { recursive: true, force: true })
  // Not recursive, so this fails if anything appeared at the path in between.
  await mkdir(folder)
  await chmod(folder, 0o2770)
  await downloadVerified(fetch, resolved.url, join(folder, INSTALLER), resolved.hash)
  await agent(
    'server.install',
    { name, args: install.args, javaMajor: resolved.javaMajor },
    { timeoutMs: 16 * 60_000 },
  )
  for (const k of install.keep) {
    if (!(await lstat(join(folder, k)).catch(() => null))) {
      throw new Error(`The installer finished without making ${k}.`)
    }
  }
  return folder
}
