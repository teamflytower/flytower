import { z } from 'zod'
import { SPEC_SCHEMA_PATH, ServerSpec, compactSpec } from '../../../shared/spec'
import { schema } from '../../db'
import { budgetProblem } from '../../memory'
import { previewCreate } from '../../spec/preview'
import { specProblems, toYaml } from '../../spec/yaml'

const Body = z.object({ spec: z.unknown() })

/**
 * What creating a server from this spec would download, for the wizard's Review step, and
 * the spec as YAML to create it with (or to edit first). Answers `{ ok: false, issues }` for a
 * spec that doesn't check out.
 */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'servers.create')
  const body = await readValidatedBody(event, Body.parse)
  const parsed = ServerSpec.safeParse(body.spec)
  if (!parsed.success) {
    return {
      ok: false as const,
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    }
  }
  const spec = parsed.data
  const problems = specProblems(spec)
  if (problems.length) {
    return {
      ok: false as const,
      issues: problems.map((p) => ({ path: p.path.join('.'), message: p.message })),
    }
  }
  const rows = useDb()
    .select({ name: schema.servers.name, port: schema.servers.port, rcon: schema.servers.rconPort })
    .from(schema.servers)
    .all()
  const used = new Set([...rows.flatMap((r) => [r.port, r.rcon]), ...useRouting().reservedPorts()])
  const jobs = useJobs()
  const preview = await providerCall(() =>
    previewCreate(spec, {
      loaders: useLoaders(),
      modrinth: useModrinth(),
      hangar: useHangar(),
      vanillatweaks: useVanillaTweaks(),
      nameTaken: (name) => rows.some((r) => r.name === name),
      portTaken: (port) => used.has(port),
      memoryProblem: (name, memoryMb) =>
        budgetProblem(jobs.totalMemoryMb(), jobs.memoryUsers(), { name, memoryMb }),
    }),
  )
  const yaml = toYaml(compactSpec(spec), new URL(SPEC_SCHEMA_PATH, relyingParty(event).origin).href)
  return { ok: true as const, preview, yaml }
})
