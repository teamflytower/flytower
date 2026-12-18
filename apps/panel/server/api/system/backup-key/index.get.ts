/** The backup key's public half and whether its recovery kit has been downloaded. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.integrations')
  return { key: useBackupKeys().state() }
})
