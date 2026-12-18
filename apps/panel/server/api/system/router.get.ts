import { defaultMessages } from '../../routing/table'

/**
 * One address for every server: the switch, its port and messages, live counts, whether it is still waiting for its port (#323), and which
 * servers see players' real addresses.
 */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.network')
  const routing = useRouting()
  const status = await routing.status()
  return {
    settings: routing.settings(),
    defaults: defaultMessages(useBranding().settings().name),
    status,
    waiting: await routing.waiting(status),
    addresses: await routing.addresses(),
  }
})
