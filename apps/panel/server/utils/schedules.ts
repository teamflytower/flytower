import { gameColour } from '../../shared/branding'
import { readTrimRules, toToolRules } from '../../shared/trim-rules'
import { ScheduleService } from '../schedules/service'

let service: ScheduleService | undefined

/**
 * Restarts a server the way the panel's Restart button does: the restart alert goes out and
 * crash detection expects it. Resolves once systemd reports it running again.
 */
async function restartLikeTheButton(name: string) {
  useConsole().forget(name)
  syncLogWatcher()
  useLogWatcher().restartPressed(name)
  try {
    await agent('service.restart', { server: name }, { timeoutMs: 150_000 })
  } catch (err) {
    useLogWatcher().restartFailed(name)
    throw new Error(`Couldn't restart: ${(err as Error).message}`, { cause: err })
  }
  await useStatus().poke()
  await useJobs().waitActive(name)
}

/**
 * Trims a server's unused chunks with its saved rules, as the World tab's Trim button does,
 * and resolves with the job's summary. The job takes the server's lock straight away.
 */
async function trimLikeTheButton(name: string): Promise<string> {
  const rules = toToolRules(readTrimRules(findServer(name).trim))
  const { done } = useWorld().trim(name, rules)
  useStatus().poke()
  const job = await done
  if (job.state === 'failed') throw new Error(job.message ?? 'The trim failed.')
  return job.message ?? 'Trimmed'
}

/** The one scheduled-task service for this process. */
export function useSchedules(): ScheduleService {
  service ??= new ScheduleService({
    db: useDb(),
    lock: useBackups(),
    rcon: (name, command) => runConsoleCommand(name, command, null, { timeoutMs: 30_000 }),
    isRunning: async (name) => {
      const { active } = await agent('service.status', { server: name })
      return active === 'active'
    },
    restart: restartLikeTheButton,
    trim: trimLikeTheButton,
    trimPreview: (name) => useWorld().previewUnderWay(name),
    notify: useNotify(),
    bus: useJobs().bus,
    colour: () => gameColour(useBranding().settings()),
  })
  return service
}
