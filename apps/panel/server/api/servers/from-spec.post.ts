import { z } from 'zod'
import { DEFAULT_MEMORY_MB } from '../../../shared/spec'
import { toTask } from '../../../shared/schedules'
import { JobError } from '../../jobs/runner'
import { PACK_ID } from '../../modpacks/service'
import { parseSpec } from '../../spec/yaml'

const Body = z.object({
  yaml: z.string().max(256 * 1024),
  acceptEula: z.literal(true, { error: 'You need to accept the Minecraft EULA.' }),
  /** A staged modpack whose files are copied in before the first start. */
  pack: z.string().regex(PACK_ID).optional(),
})

/**
 * Creates a server from a pasted spec: the same job as the form, with the spec's
 * properties, backup settings, schedules, public page and content list carried over. Content is installed
 * before the first start, inside the same job; the wizard's Review step shows it first.
 */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'servers.create')
  const { user } = await requireUser(event)
  const body = await readValidatedBody(event, Body.parse)
  const parsed = parseSpec(body.yaml)
  if (!parsed.ok) return parsed
  const spec = parsed.spec
  const files = body.pack
    ? await packCall(async () => {
        await useModpacks().get(body.pack!)
        return useModpacks().serverFiles(body.pack!)
      })
    : undefined
  try {
    const { jobId, done } = useJobs().createServer(
      {
        name: spec.name,
        displayName: spec.displayName ?? spec.name,
        loader: spec.loader.type,
        mcVersion: spec.loader.minecraft,
        loaderVersion: spec.loader.version ?? 'latest-stable',
        memoryMb: spec.memory ?? DEFAULT_MEMORY_MB,
        port: spec.port,
        acceptEula: true,
      },
      undefined,
      {
        properties: Object.fromEntries(
          Object.entries(spec.properties).map(([k, v]) => [k, String(v)]),
        ),
        backups: spec.backups,
        content: spec.content,
        hostname: spec.hostname ?? null,
        recovery: spec.recovery,
        probe: spec.probe,
        publicPage: spec.public,
        stats: spec.stats,
        map: spec.map,
        files,
        pack: spec.pack,
      },
    )
    void done.then((job) => {
      syncBackupSchedules()
      if (job.state === 'succeeded' && body.pack) void useModpacks().remove(body.pack)
      if (job.state === 'succeeded' && (spec.schedules?.length || spec.timezone)) {
        useSchedules().replace(spec.name, (spec.schedules ?? []).map(toTask), spec.timezone)
      }
    })
    audit(user.id, 'server.create', spec.name, { from: 'spec' })
    setResponseStatus(event, 202)
    return { ok: true as const, jobId, hasContent: spec.content.length > 0, hasFiles: !!files }
  } catch (err) {
    if (err instanceof JobError) throw createError({ statusCode: 409, statusMessage: err.message })
    throw err
  }
})
