import { z } from 'zod'
import { PersonalPatch } from '../../../notify'

const Body = PersonalPatch.extend({ id: z.number().int().optional() })

/** Sends a test to one of your own channels, or to an address you're adding. */
export default defineEventHandler(async (event) => {
  const { session } = await requireSignedIn(event)
  limit(event, 'notify-personal-test', 20)
  const { id, ...input } = await readValidatedBody(event, Body.parse)
  await notifyHttp(() => useNotify().testPersonal(session.user.id, input, id))
  return { ok: true }
})
