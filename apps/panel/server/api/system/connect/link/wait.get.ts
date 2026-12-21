/**
 * Answers once the link changes (approved, refused, expired) or after 50 seconds, so the page
 * can wait for the owner to approve without polling.
 */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.integrations')
  const connect = useConnect()
  const before = connect.state()
  if (!before.linked && before.linking) await connect.changed(50_000)
  return connect.state()
})
