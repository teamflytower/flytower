/** The signed-in person's own notification channels, without secrets. */
export default defineEventHandler(async (event) => {
  const { session } = await requirePerson(event)
  return useNotify().personalChannels(session.user.id)
})
