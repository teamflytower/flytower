/** The starters the Start page offers: this panel's own first, then the built-in ones. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'servers.create')
  return [...useSavedStarters().list(), ...useStarters().list()]
})
