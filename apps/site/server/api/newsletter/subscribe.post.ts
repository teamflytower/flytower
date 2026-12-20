import { CONSENT_VERSION } from '../../utils/newsletter'
import { checkSignUp, refuse, storesNothing } from '../../utils/sign-up'

// Mailing list sign-up. The site checks the request (see checkSignUp) and then hands the address
// to the mailing list service over the LISTS service binding, which stores it as unconfirmed and
// emails a confirmation link. Every accepted request gets the same reply, so the form can't be
// used to find out who is already on the list.
export default defineEventHandler(async (event) => {
  if (!useRuntimeConfig(event).public.newsletterOpen) throw refuse(404, 'closed')

  const checked = await checkSignUp(event)
  if (!checked) return { ok: true }
  const { env, email } = checked

  // A preview's binding would reach the live list, so previews have none.
  if (!env.LISTS) {
    if (storesNothing(env)) return { ok: true }
    throw refuse(503, 'unavailable')
  }
  try {
    await env.LISTS.subscribe({ list: 'newsletter', email, consentVersion: CONSENT_VERSION })
  } catch {
    throw refuse(503, 'unavailable')
  }
  return { ok: true }
})
