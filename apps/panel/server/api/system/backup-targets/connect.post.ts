import { offsiteHttp } from '../../../backups/offsite-http'

/** Adds Flytower Connect as a target, once the linked plan includes backup storage. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.integrations')
  const { user } = await requireElevated(event)
  const state = useConnect().state()
  if (!state.linked) {
    throw createError({ statusCode: 409, statusMessage: 'Link this panel to Connect first.' })
  }
  if (!state.entitlements.backup_gb) {
    throw createError({ statusCode: 409, statusMessage: "Your plan doesn't include backups." })
  }
  const added = await offsiteHttp(() => useOffsite().addConnectTarget())
  audit(user.id, 'backup.target.add', null, { name: added.name, kind: 'connect', encrypt: true })
  return added
})
