import { z } from 'zod'
import { BuildTag } from '@flytower/protocol'

const Body = z.object({ build: BuildTag })

/**
 * Installs a pull request's build, or a nightly, through the agent, which copies the database
 * first (or puts the copy back, moving from one test build to another). Only builds on offer:
 * an experiment pull request's, or the newest nightly. The panel restarts partway, as for an
 * update. Needs a recent passkey check.
 */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.updates')
  const { user } = await requireElevated(event)
  const { build } = await readValidatedBody(event, Body.parse)
  if (!experimentsEnabled()) {
    throw createError({ statusCode: 409, statusMessage: 'Switch Experiments on first.' })
  }
  const status = await experimentsStatus(true)
  const offered =
    status.offered.find((p) => p.build.tag === build) ??
    (status.nightly?.tag === build ? status.nightly : null)
  if (!offered) {
    throw createError({
      statusCode: 404,
      statusMessage: `${build} isn't on offer: it may have been merged, closed or replaced.`,
    })
  }
  try {
    await agent('update.try', { build }, { timeoutMs: 10 * 60_000 })
  } catch (err) {
    throw createError({ statusCode: 502, statusMessage: (err as Error).message })
  }
  const version = 'build' in offered ? offered.build.version : offered.version
  audit(user.id, 'update.try', build, { version })
  return { started: true, version }
})
