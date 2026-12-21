/** The link to Flytower Connect, without any key. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.integrations')
  return useConnect().state()
})
