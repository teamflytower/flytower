/** The signed-in person's own notification channels, without secrets. */
export default defineEventHandler(async (event) => {
  const { session } = await requireSignedIn(event)
  return useNotify().personalChannels(session.user.id)
})
