import { signUpEnv, storesNothing } from '../../utils/sign-up'

// Whether the waitlist form shows. The platform decides, so opening the waitlist is one switch
// there. Pages are prerendered, so the page asks this from the browser.
export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'no-store')
  const env = signUpEnv(event)
  if (!env.LISTS) return { open: storesNothing(env) }
  // A platform release without the waitlist methods throws here, which reads as closed.
  const open = await Promise.resolve()
    .then(() => env.LISTS!.waitlistOpen())
    .catch(() => false)
  return { open: open === true }
})
