import { cleanInterests, WAITLIST_CONSENT_VERSION } from '../../utils/waitlist'
import { checkSignUp, refuse, storesNothing } from '../../utils/sign-up'

// Waitlist sign-up. Same checks as the mailing list form, then the platform stores the address as
// unconfirmed with the services ticked and emails a confirmation link. The reply is the same
// whether or not the address was already on the waitlist.
export default defineEventHandler(async (event) => {
  const checked = await checkSignUp(event)
  if (!checked) return { ok: true }
  const { env, email, body } = checked

  const interests = cleanInterests(body.interests)
  if (!interests) throw refuse(400, 'bad_body')

  if (!env.LISTS) {
    if (storesNothing(env)) return { ok: true }
    throw refuse(503, 'unavailable')
  }
  if (!(await Promise.resolve(env.LISTS.waitlistOpen()).catch(() => false)))
    throw refuse(404, 'closed')
  try {
    await env.LISTS.joinWaitlist({ email, interests, consentVersion: WAITLIST_CONSENT_VERSION })
  } catch {
    throw refuse(503, 'unavailable')
  }
  return { ok: true }
})
