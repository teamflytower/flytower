/**
 * The profiler (#423): starts recordings through the agent, follows each one through the
 * probe's reports, and reads what the probe saved in `.flytower-profiles`. A recording in
 * progress lives here in memory; a finished one is its files, so nothing goes in the database.
 */
import type { Params, SubEvent } from '@flytower/protocol'
import { AgentError } from '@flytower/protocol'
import { FileError, downloadPath, list, remove } from './files'
import {
  KEEP_PROFILES,
  MAX_SUMMARY_BYTES,
  PROFILES_DIR,
  ProfileIdPattern,
  ProfileReport,
  newProfileId,
  probeCanProfile,
  type ProfileEntry,
} from '../shared/profiles'

export type ProfileEvent = Extract<SubEvent<'probe.follow'>, { type: 'profile' | 'profileLive' }>

/** How long the probe has to answer a start. */
const START_GRACE_MS = 15_000
/** How long saving and summarising may take once a recording ends. */
const SAVE_GRACE_MS = 5 * 60_000

export class ProfileError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'ProfileError'
  }
}

export interface ProfileDeps {
  serverDir: (name: string) => string
  agent: <V extends 'profile.start' | 'profile.stop'>(
    verb: V,
    params: Params<V>,
  ) => Promise<unknown>
  /** The version of the server's probe if it's reporting now, or null. */
  probeVersion: (server: string) => string | null
  /** Tells anyone watching the server's recordings that the list changed. */
  publish: (server: string, entries: ProfileEntry[]) => void
  now?: () => number
}

interface Live {
  entry: ProfileEntry
  timer: ReturnType<typeof setTimeout> | null
}

export class Profiles {
  private live = new Map<string, Map<string, Live>>()
  private now: () => number

  constructor(private deps: ProfileDeps) {
    this.now = deps.now ?? Date.now
  }

  /** Starts a recording. One at a time on each server. */
  async start(server: string, seconds: number): Promise<ProfileEntry> {
    const probe = this.deps.probeVersion(server)
    if (probe === null) {
      throw new ProfileError(409, "Tick timing isn't running. Turn it on and restart the server.")
    }
    // The server loaded its probe when it started, so an update needs a restart.
    if (!probeCanProfile(probe)) throw new ProfileError(409, 'Restart the server to record.')
    const running = [...(this.live.get(server)?.values() ?? [])].find((l) =>
      ['starting', 'recording', 'saving'].includes(l.entry.state),
    )
    if (running) throw new ProfileError(409, 'Already recording.')
    const id = newProfileId(this.now())
    const entry: ProfileEntry = {
      id,
      state: 'starting',
      startedAt: this.now(),
      seconds,
      error: null,
      bytes: null,
    }
    const live: Live = { entry, timer: null }
    this.servers(server).set(id, live)
    this.expect(server, live, START_GRACE_MS, "The server didn't start recording.")
    try {
      await this.deps.agent('profile.start', { server, id, seconds })
    } catch (err) {
      this.fail(server, live, err instanceof AgentError ? err.message : String(err))
      throw new ProfileError(409, "Couldn't reach the server's probe. Is it running?")
    }
    await this.publish(server)
    return entry
  }

  /** Ends a recording early; what it has so far is saved. */
  async stop(server: string, id: string) {
    const live = this.live.get(server)?.get(id)
    if (!live || !['starting', 'recording'].includes(live.entry.state)) {
      throw new ProfileError(409, "That isn't recording.")
    }
    await this.deps.agent('profile.stop', { server, id })
  }

  /** A step the probe reported. */
  take(server: string, event: ProfileEvent) {
    const live = this.live.get(server)?.get(event.id)
    if (event.type === 'profileLive') {
      if (live?.entry.state !== 'recording') return
      const { type: _type, id: _id, ...so } = event
      live.entry.live = so
      void this.publish(server)
      return
    }
    // A recording the panel didn't start (from before a restart, say) shows once it's saved.
    if (!live) {
      if (event.state === 'done') void this.finished(server)
      return
    }
    if (event.state === 'recording') {
      live.entry.state = 'recording'
      live.entry.startedAt = this.now()
      const seconds = live.entry.seconds ?? 600
      this.expect(server, live, seconds * 1000 + SAVE_GRACE_MS, 'The recording never came back.')
    } else if (event.state === 'saving') {
      live.entry.state = 'saving'
      live.entry.live = null
      this.expect(server, live, SAVE_GRACE_MS, 'Saving the recording took too long.')
    } else if (event.state === 'failed') {
      this.fail(server, live, event.error ?? "Couldn't record.")
      return
    } else {
      this.clear(live)
      this.servers(server).delete(event.id)
      void this.finished(server)
      return
    }
    void this.publish(server)
  }

  /** Recordings in progress or failed, then the saved ones, newest first. */
  async list(server: string): Promise<ProfileEntry[]> {
    const saved = await this.saved(server)
    // Read after the folder, so a list that took a while still has the latest live view.
    const pending = [...(this.live.get(server)?.values() ?? [])].map((l) => ({ ...l.entry }))
    return [...pending, ...saved].sort((a, b) => b.id.localeCompare(a.id))
  }

  /** A saved recording's summary, checked. */
  async report(server: string, id: string): Promise<ProfileReport> {
    this.checkId(id)
    const { file, size } = await this.file(server, `${id}.json`)
    if (size > MAX_SUMMARY_BYTES) throw new ProfileError(413, 'That summary is too big to show.')
    let parsed: unknown
    try {
      parsed = await Bun.file(file).json()
    } catch {
      throw new ProfileError(422, "That summary can't be read.")
    }
    const report = ProfileReport.safeParse(parsed)
    if (!report.success || report.data.id !== id) {
      throw new ProfileError(422, "That summary isn't one Flytower can show.")
    }
    return report.data
  }

  /** The recording itself, to download. */
  async recording(server: string, id: string) {
    this.checkId(id)
    return this.file(server, `${id}.jfr`)
  }

  /** Deletes a saved recording, or forgets a failed one. */
  async remove(server: string, id: string) {
    this.checkId(id)
    const live = this.live.get(server)?.get(id)
    if (live) {
      if (live.entry.state !== 'failed') throw new ProfileError(409, 'Still recording.')
      this.servers(server).delete(id)
    } else {
      await this.removeFiles(server, id, true)
    }
    await this.publish(server)
  }

  private async finished(server: string) {
    await this.prune(server)
    await this.publish(server)
  }

  /** Keeps the newest KEEP_PROFILES recordings. */
  private async prune(server: string) {
    const saved = await this.saved(server)
    for (const old of saved.slice(KEEP_PROFILES)) {
      await this.removeFiles(server, old.id, false).catch(() => {})
    }
  }

  private async removeFiles(server: string, id: string, mustExist: boolean) {
    const root = this.deps.serverDir(server)
    let removed = 0
    for (const name of [`${id}.json`, `${id}.jfr`]) {
      try {
        await remove(root, `${PROFILES_DIR}/${name}`)
        removed++
      } catch (err) {
        if (!(err instanceof FileError && err.status === 404)) throw err
      }
    }
    if (mustExist && !removed) throw new ProfileError(404, 'No such recording.')
  }

  /** The saved recordings: a summary and its .jfr, by id, newest first. */
  private async saved(server: string): Promise<ProfileEntry[]> {
    let entries
    try {
      entries = await list(this.deps.serverDir(server), PROFILES_DIR)
    } catch (err) {
      if (err instanceof FileError) return []
      throw err
    }
    const files = new Map(entries.filter((e) => e.type === 'file').map((e) => [e.name, e]))
    const out: ProfileEntry[] = []
    for (const [name, e] of files) {
      const id = name.slice(0, -'.json'.length)
      if (!name.endsWith('.json') || !ProfileIdPattern.test(id)) continue
      const jfr = files.get(`${id}.jfr`)
      out.push({
        id,
        state: 'ready',
        startedAt: idTime(id) ?? e.modified,
        seconds: null,
        error: null,
        bytes: jfr?.size ?? null,
      })
    }
    return out.sort((a, b) => b.id.localeCompare(a.id))
  }

  private async file(server: string, name: string) {
    try {
      return await downloadPath(this.deps.serverDir(server), `${PROFILES_DIR}/${name}`)
    } catch (err) {
      if (err instanceof FileError) throw new ProfileError(err.status, 'No such recording.')
      throw err
    }
  }

  private checkId(id: string) {
    if (!ProfileIdPattern.test(id)) throw new ProfileError(404, 'No such recording.')
  }

  private servers(server: string) {
    let m = this.live.get(server)
    if (!m) this.live.set(server, (m = new Map()))
    return m
  }

  /** Fails the recording if the probe hasn't moved it on within `ms`. */
  private expect(server: string, live: Live, ms: number, why: string) {
    this.clear(live)
    live.timer = setTimeout(() => this.fail(server, live, why), ms)
    live.timer.unref?.()
  }

  private clear(live: Live) {
    if (live.timer) clearTimeout(live.timer)
    live.timer = null
  }

  private fail(server: string, live: Live, error: string) {
    this.clear(live)
    live.entry.state = 'failed'
    live.entry.error = error
    void this.publish(server)
  }

  private async publish(server: string) {
    this.deps.publish(server, await this.list(server).catch(() => []))
  }
}

/** When an id was made: it starts with the time in base 36. */
function idTime(id: string): number | null {
  const t = parseInt(id.slice(0, 8), 36)
  return Number.isFinite(t) && t > 1.6e12 && t < 4e12 ? t : null
}
