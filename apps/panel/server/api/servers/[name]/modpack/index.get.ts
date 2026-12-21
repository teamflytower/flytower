import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { schema } from '../../../../db'
import { findPackUpdate } from '../../../../modpacks/follow'

const Params = z.object({ name: z.string().max(40) })

/** The modpack a server follows, and a newer version of it if there is one. */
export default defineEventHandler(async (event) => {
  await requireServerPermission(event, 'server.view')
  const { name } = await getValidatedRouterParams(event, Params.parse)
  const ref = useDb()
    .select({ pack: schema.servers.pack })
    .from(schema.servers)
    .where(eq(schema.servers.name, name))
    .get()?.pack
  if (!ref) return { pack: null }
  const source = usePackSource()
  const [versions, [project]] = await providerCall(() =>
    Promise.all([source.modpackVersions(ref.modrinth), source.projects([ref.modrinth])]),
  )
  const update = await providerCall(() => findPackUpdate(ref, source))
  return {
    pack: {
      ...ref,
      title: project?.title ?? ref.modrinth,
      versionNumber:
        versions.find((v) => v.versionId === ref.version)?.versionNumber ?? ref.version,
      update: update && { from: update.from, to: update.to },
    },
  }
})
