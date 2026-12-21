import { z } from 'zod'
import { FRESH_MS } from '../../../metrics/probe'
import { probeFits } from '../../../../shared/probe'

const Params = z.object({ name: z.string().max(40) })

/**
 * The server's flytower-probe: whether it's on, whether this server can load it, and what it
 * said lately. `live` is false when there's no current summary, so tick times come from the
 * console instead; `reason` says why when the panel can tell.
 */
export default defineEventHandler(async (event) => {
  await requireServerPermission(event, 'server.view')
  const { name } = await getValidatedRouterParams(event, Params.parse)
  const server = findServer(name)
  const fits = probeFits(server.mcVersion, server.javaMajor)
  const state = useProbes().state(name)
  const summary = state?.summary ?? null
  const live = !!summary && Date.now() - summary.at <= FRESH_MS
  const broken = summary
    ? Object.entries(summary.report.hooks).find(([, v]) => v !== 'ok' && v !== 'waiting')
    : undefined
  const reason = !server.probe
    ? 'Turned off'
    : !fits
      ? 'Needs Minecraft 26.1 or later'
      : broken
        ? `The ${broken[0]} hook: ${broken[1]}`
        : live
          ? null
          : 'No report yet. It starts with the server.'
  return {
    on: server.probe,
    fits,
    live,
    reason,
    summary: live ? summary!.report : null,
    spikes: state?.spikes ?? [],
  }
})
