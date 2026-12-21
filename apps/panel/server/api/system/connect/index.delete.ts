/** Unlinks the panel from Flytower Connect. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.integrations')
  const { user } = await requireElevated(event)
  const connect = useConnect()
  const before = connect.state()
  const { reached } = await connect.unlink()
  if (before.linked) audit(user.id, 'connect.unlink', null, { name: before.name, reached })
  return { ...connect.state(), reached }
})
