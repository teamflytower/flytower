import { authenticationOptions } from '../../auth/passkeys'

export default defineEventHandler(async (event) => {
  await requirePerson(event)
  return authenticationOptions(relyingParty(event), 'elevate')
})
