import { z } from 'zod'

const Params = z.object({ name: z.string().max(40), path: z.string().max(80) })

/**
 * One recording (#423): GET `<id>` its summary, GET `<id>/download` the .jfr, POST `<id>/stop`
 * ends it early, DELETE `<id>` deletes it. One catch-all rather than four routes: each route
 * Nitro knows makes every typed `$fetch` in the app harder to check, and the panel is near
 * TypeScript's limit.
 */
export default defineEventHandler(async (event) => {
  await requireServerPermission(event, 'server.profile')
  const { name, path } = await getValidatedRouterParams(event, Params.parse)
  findServer(name)
  const [id = '', what = '', ...rest] = path.split('/')
  const method = event.method
  if (rest.length === 0 && !what && method === 'GET') {
    const report: unknown = await profileAction(event, () => useProfiles().report(name, id))
    return report
  }
  if (rest.length === 0 && what === 'download' && method === 'GET') {
    const { file, size } = await profileAction(event, () => useProfiles().recording(name, id))
    return new Response(Bun.file(file), {
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': String(size),
        'content-disposition': `attachment; filename="${name}-${id}.jfr"`,
      },
    })
  }
  if (rest.length === 0 && what === 'stop' && method === 'POST') {
    const { user } = await requireUser(event)
    await profileAction(event, () => useProfiles().stop(name, id))
    audit(user.id, 'profile.stop', name, { id })
    return { stopping: true }
  }
  if (rest.length === 0 && !what && method === 'DELETE') {
    const { user } = await requireUser(event)
    await profileAction(event, () => useProfiles().remove(name, id))
    audit(user.id, 'profile.delete', name, { id })
    return { deleted: true }
  }
  throw createError({ statusCode: 404, statusMessage: 'Not found.' })
})
