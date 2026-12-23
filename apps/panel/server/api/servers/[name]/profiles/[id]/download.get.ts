import { z } from 'zod'

const Params = z.object({ name: z.string().max(40), id: z.string().max(40) })

/** The recording as a .jfr file, to open in JDK Mission Control or another tool. */
export default defineEventHandler(async (event) => {
  await requireServerPermission(event, 'server.profile')
  const { name, id } = await getValidatedRouterParams(event, Params.parse)
  findServer(name)
  const { file, size } = await profileAction(event, () => useProfiles().recording(name, id))
  const download = `${name}-${id}.jfr`
  return new Response(Bun.file(file), {
    headers: {
      'content-type': 'application/octet-stream',
      'content-length': String(size),
      'content-disposition': `attachment; filename="${download}"`,
    },
  })
})
