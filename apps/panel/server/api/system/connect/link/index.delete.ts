/** Stops waiting for the link code to be approved. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.integrations')
  return useConnect().cancelLink()
})
