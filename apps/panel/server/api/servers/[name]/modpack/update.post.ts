import { z } from 'zod'
import { specFromServer } from '../../../../spec/from-server'
import { findPackUpdate, specForPackUpdate } from '../../../../modpacks/follow'

const Params = z.object({ name: z.string().max(40) })

/**
 * The spec that moves a server to the newest version of its modpack, for the usual plan and
 * apply. Both pack versions are fetched from Modrinth to see which mods are the pack's.
 */
export default defineEventHandler(async (event) => {
  await requireServerPermission(event, 'content.manage')
  const { name } = await getValidatedRouterParams(event, Params.parse)
  const spec = specFromServer(
    findServer(name),
    await readProperties(name),
    useOffsite().targets(),
    useSchedules().tasks(name),
  )
  const ref = spec.pack
  if (!ref)
    throw createError({ statusCode: 400, statusMessage: "This server doesn't follow a modpack." })
  const update = await providerCall(() => findPackUpdate(ref, usePackSource()))
  if (!update) return { ok: false as const, message: "It's on the newest version." }
  const packs = useModpacks()
  const [before, after] = await packCall(() =>
    Promise.all([
      packs.fromModrinth(ref.modrinth, ref.version),
      packs.fromModrinth(ref.modrinth, update.newest.versionId),
    ]),
  )
  await Promise.all([packs.remove(before.id), packs.remove(after.id)])
  if (after.plan.problems.length) {
    return { ok: false as const, message: after.plan.problems[0]! }
  }
  return {
    ok: true as const,
    title: update.title,
    from: update.from,
    to: update.to,
    spec: specForPackUpdate(spec, before.plan, after.plan, {
      modrinth: ref.modrinth,
      version: update.newest.versionId,
    }),
  }
})
