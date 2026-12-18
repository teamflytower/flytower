import { installerCommand, providerLabel, servedCertificate, tlsSettings } from '../../certificates'

/** How this machine gets certificates, and the one Caddy is serving for the panel now. */
export default defineEventHandler(async (event) => {
  await requirePermission(event, 'system.network')
  const { rpId } = useRuntimeConfig()
  const settings = tlsSettings()
  return {
    domain: rpId || null,
    method: settings.method,
    provider: settings.provider,
    providerLabel: providerLabel(settings.provider),
    wildcard: settings.wildcard,
    certificate: rpId ? await servedCertificate(rpId) : null,
    command: rpId ? installerCommand(rpId, settings) : null,
  }
})
