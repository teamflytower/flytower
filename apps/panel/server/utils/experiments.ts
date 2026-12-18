import { getSetting } from '../settings'
import {
  buildOf,
  fetchExperimentPulls,
  fetchPullState,
  newestNightly,
  offeredPulls,
  pullUrl,
  testBuildsFrom,
  type ExperimentPull,
  type PullState,
  type TestBuild,
} from '../experiments'
import { cachedReleases, compareVersions, newestRelease, updateChannel } from '../updates'
import type {
  ExperimentBuild,
  ExperimentsStatus,
  OfferedExperiment,
  RunningExperiment,
} from '../../shared/experiments'

const TEN_MINUTES = 10 * 60_000

let pulls: { at: number; list: ExperimentPull[] } | null = null
const states = new Map<number, { at: number; state: PullState }>()

/** Whether Experiments is switched on. */
export function experimentsEnabled(): boolean {
  return getSetting(useDb(), 'experiments')?.enabled === true
}

/** What's running, as the agent says; the experiment is null on a release (or an older agent). */
export async function updateStatus() {
  const status = await agent('update.status', {}).catch(() => null)
  return {
    status,
    current: status?.current ?? useRuntimeConfig().version,
    experiment: status?.experiment ?? null,
  }
}

/** Test builds on GitHub, checked at most every ten minutes. */
export async function testBuilds(force = false): Promise<TestBuild[]> {
  return testBuildsFrom(await cachedReleases(force, TEN_MINUTES))
}

async function experimentPulls(force = false): Promise<ExperimentPull[]> {
  if (force || !pulls || Date.now() - pulls.at > TEN_MINUTES) {
    pulls = { at: Date.now(), list: await fetchExperimentPulls() }
  }
  return pulls.list
}

async function pullState(number: number): Promise<PullState | null> {
  const hit = states.get(number)
  if (hit && Date.now() - hit.at < TEN_MINUTES) return hit.state
  try {
    const state = await fetchPullState(number)
    states.set(number, { at: Date.now(), state })
    return state
  } catch {
    return hit?.state ?? null
  }
}

const buildFor = (b: TestBuild): ExperimentBuild => ({
  tag: b.tag,
  version: b.version,
  url: b.url,
  publishedAt: b.publishedAt,
  notes: b.notes,
})

/** The test build running, with its pull request's state, or null on a release. */
export async function runningExperiment(): Promise<RunningExperiment | null> {
  const { experiment } = await updateStatus()
  if (!experiment) return null
  const build = buildOf(experiment.version)
  const base = {
    build: experiment.build,
    version: experiment.version,
    from: experiment.from,
    since: experiment.since,
  }
  if (build?.kind === 'pr' && build.number) {
    const state = await pullState(build.number)
    return {
      ...base,
      kind: 'pr',
      number: build.number,
      title: state?.title ?? null,
      url: state?.url ?? pullUrl(build.number),
      state: state?.state ?? 'unknown',
      includes: [],
    }
  }
  const nightly = (await testBuilds().catch(() => [])).find((b) => b.tag === experiment.build)
  return {
    ...base,
    kind: 'nightly',
    number: null,
    title: null,
    url:
      nightly?.url ?? `https://github.com/teamflytower/flytower/releases/tag/${experiment.build}`,
    state: 'open',
    includes: (nightly?.note?.included ?? []).map((p) => ({ number: p.number, title: p.title })),
  }
}

/** Everything System, Updates shows about experiments. */
export async function experimentsStatus(force = false): Promise<ExperimentsStatus> {
  const enabled = experimentsEnabled()
  const { current } = await updateStatus()
  const running = await runningExperiment()
  const { channel } = updateChannel(getSetting(useDb(), 'update.channel'), current)
  let checkError: string | null = null
  let backTo: string | null = null
  let offered: OfferedExperiment[] = []
  let nightly: ExperimentsStatus['nightly'] = null
  try {
    if (running) backTo = (await newestRelease(channel, force))?.version ?? null
    if (enabled) {
      const [builds, list] = await Promise.all([testBuilds(force), experimentPulls(force)])
      offered = offeredPulls(list, builds).map((p) => ({
        number: p.number,
        title: p.title,
        body: p.body,
        author: p.author,
        url: p.url,
        draft: p.draft,
        behind: p.behind,
        stale: p.stale,
        build: buildFor(p.build),
      }))
      const n = newestNightly(builds)
      nightly = n && {
        ...buildFor(n),
        includes: (n.note?.included ?? []).map((p) => ({ number: p.number, title: p.title })),
        skipped: n.note?.skipped ?? [],
      }
    }
  } catch (err) {
    checkError = `Couldn't ask GitHub: ${(err as Error).message}`
  }
  return { enabled, running, backTo: { channel, version: backTo }, offered, nightly, checkError }
}

/** An update offered to the System page and the update check. */
export interface OfferedUpdate {
  version: string
  notes: string
  url: string
  publishedAt: string
  prerelease: boolean
  /** A newer nightly, installed through `update.try`. */
  build?: string
}

/**
 * What to offer as an update. On a pull request build, nothing: going back is the way off it.
 * On a nightly, a newer nightly. Otherwise the newest release on the channel.
 */
export async function offeredUpdate(
  current: string,
  experiment: { build: string } | null,
  channel: 'stable' | 'beta',
  force: boolean,
): Promise<OfferedUpdate | null> {
  if (experiment) {
    if (!experiment.build.startsWith('nightly-')) return null
    const n = newestNightly(await testBuilds(force))
    if (!n || compareVersions(n.version, current) <= 0) return null
    return {
      version: n.version,
      notes: n.notes,
      url: n.url,
      publishedAt: n.publishedAt,
      prerelease: true,
      build: n.tag,
    }
  }
  const newest = await newestRelease(channel, force)
  return newest && compareVersions(newest.version, current) > 0 ? newest : null
}
