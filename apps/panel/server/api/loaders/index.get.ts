/** The loaders the wizard can offer. */
export default defineEventHandler(async (event) => {
  await requireSignedIn(event)
  return useLoaderSources()
    .list()
    .map((l) => ({ id: l.id, name: l.name }))
})
