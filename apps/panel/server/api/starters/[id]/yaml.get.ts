import { z } from 'zod'
import { SAVED_ID, STARTER_ID } from '../../../../shared/starters'
import { starterYaml } from '../../../starters/saved'

const Params = z.object({ id: z.string().regex(STARTER_ID).or(z.string().regex(SAVED_ID)) })

/** A starter as a YAML file, to keep or to add to another panel. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'servers.create')
  const { id } = await getValidatedRouterParams(event, Params.parse)
  const saved = useSavedStarters().yaml(id)
  const builtIn = useStarters().get(id)
  const text = saved ?? (builtIn && starterYaml(builtIn))
  if (!text) throw createError({ statusCode: 404, statusMessage: 'No such starter.' })
  setResponseHeaders(event, {
    'content-type': 'application/yaml; charset=utf-8',
    'content-disposition': `attachment; filename="${id}.starter.yaml"`,
  })
  return text
})
