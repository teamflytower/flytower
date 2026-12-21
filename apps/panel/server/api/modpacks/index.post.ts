import { z } from 'zod'

const Body = z.object({
  project: z.string().regex(/^[\w.-]{1,64}$/),
  version: z
    .string()
    .regex(/^[\w]{1,32}$/)
    .optional(),
})

/** Fetches a modpack from Modrinth and gets it ready for the wizard. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'servers.create')
  const { project, version } = await readValidatedBody(event, Body.parse)
  const staged = await packCall(() => useModpacks().fromModrinth(project, version))
  return { id: staged.id }
})
