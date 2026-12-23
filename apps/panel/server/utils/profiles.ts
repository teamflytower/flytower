import type { H3Event } from 'h3'
import { ProfileError, Profiles } from '../profiles'

let service: Profiles | undefined

/** The one profiler service for this process (#423). */
export function useProfiles(): Profiles {
  service ??= new Profiles({
    serverDir,
    agent: (verb, params) => agent(verb, params),
    probeVersion: (server) => useProbes().fresh(server)?.probe ?? null,
    publish: (server, entries) => useJobs().bus.publish(`profiles:${server}`, entries),
  })
  return service
}

/** Runs a profiler step, turning its refusals into HTTP errors. */
export async function profileAction<T>(_event: H3Event, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof ProfileError) {
      throw createError({ statusCode: err.status, statusMessage: err.message })
    }
    throw err
  }
}
