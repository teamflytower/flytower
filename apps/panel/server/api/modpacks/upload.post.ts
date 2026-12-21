import { MAX_PACK_BYTES } from '../../modpacks/service'

/** Takes an uploaded `.mrpack` (the request body) and gets it ready for the wizard. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'servers.create')
  const length = Number(getRequestHeader(event, 'content-length') ?? 0)
  if (length > MAX_PACK_BYTES)
    throw createError({ statusCode: 413, statusMessage: 'That pack is too big.' })
  const name = decodeURIComponent(getRequestHeader(event, 'x-file-name') ?? 'pack.mrpack')
  const body = getRequestWebStream(event)
  if (!body) throw createError({ statusCode: 400, statusMessage: 'No file came through.' })
  const staged = await packCall(() => useModpacks().fromUpload(name, body))
  return { id: staged.id }
})
