import { z } from 'zod'
import { PROFILE_SECONDS } from '../../../../../shared/profiles'

const Params = z.object({ name: z.string().max(40) })
const Body = z
  .object({
    seconds: z
      .number()
      .int()
      .refine((s) => (PROFILE_SECONDS as readonly number[]).includes(s), 'Pick a listed length.'),
  })
  .strict()

/** Starts recording a profile with Java Flight Recorder, through the server's probe (#423). */
export default defineEventHandler(async (event) => {
  await requireServerPermission(event, 'server.profile')
  const { user } = await requireUser(event)
  const { name } = await getValidatedRouterParams(event, Params.parse)
  const { seconds } = await readValidatedBody(event, Body.parse)
  findServer(name)
  const entry = await profileAction(event, () => useProfiles().start(name, seconds))
  audit(user.id, 'profile.start', name, { id: entry.id, seconds })
  return entry
})
