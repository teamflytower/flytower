import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { schema } from '../../../db'

const Body = z.object({ major: z.number().int().min(8).max(99) })

/**
 * Updates one Java to Adoptium's newest build. The agent installs it beside the old one and
 * points the servers on it at the new build; nothing is stopped, and each server switches at
 * its next start. Installs software as root, so it needs a recent passkey check, like
 * updating Flytower.
 */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.updates')
  const { user } = await requireElevated(event)
  const { major } = await readValidatedBody(event, Body.parse)
  let r
  try {
    r = await agent('runtime.update', { vendor: 'temurin', major }, { timeoutMs: 10 * 60_000 })
  } catch (err) {
    throw createError({ statusCode: 502, statusMessage: (err as Error).message })
  }
  if (r.updated && r.previous) {
    audit(user.id, 'runtime.update', null, {
      major,
      from: r.previous,
      to: r.version,
      servers: r.servers,
    })
    useJavaSwitches().expect(r.servers, major, r.previous, r.version)
  }
  // The badge clears straight away rather than at the next check.
  const servers = useDb()
    .select({ name: schema.servers.name })
    .from(schema.servers)
    .where(eq(schema.servers.javaMajor, major))
    .all()
    .map((s) => s.name)
  useUpdates().store('java', String(major), {
    major,
    installed: r.version,
    latest: null,
    servers,
  })
  return {
    updated: r.updated,
    version: r.version,
    previous: r.previous,
    waiting: useJavaSwitches().waiting(major),
  }
})
