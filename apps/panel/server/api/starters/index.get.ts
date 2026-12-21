/** The starters the Start page offers. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'servers.create')
  return useStarters().list()
})
