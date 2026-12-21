import { findPackUpdate } from '../modpacks/follow'
import { eq } from 'drizzle-orm'
import { schema } from '../db'
import { installedRuntimes, latestTemurin } from '../java-updates'
import { findMinecraftUpdate, UpdateChecker, type Summaries } from '../update-checks'
import type { ContentUpdates, FlytowerUpdate } from '../../shared/updates'

let checker: UpdateChecker | undefined

function servers() {
  return useDb()
    .select({ name: schema.servers.name, javaMajor: schema.servers.javaMajor })
    .from(schema.servers)
    .all()
}

/** What's newer than what's running. */
export async function checkFlytower(force = true): Promise<FlytowerUpdate> {
  const { current, experiment } = await updateStatus()
  // Only what the System page would offer: nightlies only on a nightly, and nothing on a pull
  // request's build.
  const newer = await offeredUpdate(current, experiment, force)
  return {
    current,
    latest: newer && { version: newer.version, prerelease: newer.prerelease, url: newer.url },
  }
}

/** Newer compatible versions of a server's installed content. */
export async function checkContent(name: string): Promise<ContentUpdates> {
  const updates = await useSpecs().contentUpdates(name)
  const ref = useDb()
    .select({ pack: schema.servers.pack })
    .from(schema.servers)
    .where(eq(schema.servers.name, name))
    .get()?.pack
  // A pack Modrinth can't answer for only loses its own line, not the other updates.
  const found = ref ? await findPackUpdate(ref, usePackSource()).catch(() => null) : null
  return {
    updates: updates.map((c) => ({ label: c.label, from: c.from, to: c.to })),
    pack: found ? { title: found.title, from: found.from, to: found.to } : null,
  }
}

/** A newer Minecraft, and the newest one everything installed is ready for. */
async function checkMinecraft(name: string) {
  const row = useDb()
    .select({ loader: schema.servers.loader, mcVersion: schema.servers.mcVersion })
    .from(schema.servers)
    .where(eq(schema.servers.name, name))
    .get()
  if (!row) throw new Error(`No server called ${name}`)
  const loader = useLoaderSources().get(row.loader)
  const versions = (await loader.minecraftVersions({ includeSnapshots: false })).map((v) => v.id)
  const specs = useSpecs()
  return findMinecraftUpdate(row.mcVersion, versions, (minecraft) =>
    specs.problemsAt(name, minecraft),
  )
}

/** Tells notification channels about new versions, each one once. */
function notifyFound<S extends keyof Summaries>(scope: S, subject: string, summary: Summaries[S]) {
  const notify = useNotify()
  if (scope === 'flytower' && notify.wants('update.flytower')) {
    const { current, latest } = summary as FlytowerUpdate
    notify.offer(
      {
        kind: 'update.flytower',
        title: latest
          ? `Flytower ${latest.version}${latest.version.includes('-nightly.') ? ' (nightly)' : ''} is out`
          : 'Flytower is up to date',
        detail: latest
          ? `You're on ${current}. Update from System, Updates, which takes a minute and keeps your servers running.`
          : undefined,
        severity: 'info',
        link: '/system/updates',
      },
      latest?.version ?? '',
    )
  }
  if (scope === 'content' && notify.wants('update.content')) {
    const { updates } = summary as ContentUpdates
    // Keyed by what's on offer, not what's installed, so a pending update isn't sent again
    // when another one turns up or something else is applied.
    const keyOf = (u: (typeof updates)[number]) => `${u.label} → ${u.to ?? '?'}`
    notify.offerEach('update.content', subject, updates.map(keyOf), (fresh) => {
      const lines = updates
        .filter((u) => fresh.includes(keyOf(u)))
        .map((u) => `${u.label}: ${u.from ?? '?'} → ${u.to ?? '?'}`)
      const waiting = updates.length - lines.length
      return {
        kind: 'update.content',
        server: subject,
        title:
          lines.length === 1
            ? 'An update for installed content'
            : `${lines.length} updates for installed content`,
        detail:
          lines.slice(0, 10).join('\n') +
          (lines.length > 10 ? `\n…and ${lines.length - 10} more` : '') +
          (waiting
            ? `\n\n${waiting === 1 ? 'One more update is' : `${waiting} more updates are`} still waiting from before.`
            : '') +
          '\n\nReview and apply them on the Content tab.',
        severity: 'info',
        link: `/servers/${subject}/content`,
      }
    })
  }
}

/** The one update checker for this process. */
export function useUpdates(): UpdateChecker {
  checker ??= new UpdateChecker({
    db: useDb(),
    sources: {
      flytower: () => checkFlytower(),
      content: checkContent,
      minecraft: checkMinecraft,
      runtimes: () => installedRuntimes(useRuntimeConfig().runtimesDir),
      latestJava: (major) => latestTemurin(major),
      servers,
      waiting: (major) => useJavaSwitches().waiting(major),
    },
    found: notifyFound,
  })
  return checker
}
