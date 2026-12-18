/**
 * How this machine gets its certificates (#281), as the installer recorded it in panel.env,
 * and the certificate Caddy is serving for the panel's name right now.
 */
import { connect, type PeerCertificate } from 'node:tls'
import { dnsProviders } from './dns-providers'

export type TlsMethod = 'http' | 'dns'

export interface TlsSettings {
  method: TlsMethod
  /** The DNS host's id, with --tls dns. */
  provider: string | null
  /** The base name of the wildcard certificate (*.<wildcard>), if any. */
  wildcard: string | null
}

/** The installer's choice. Installs from before 1.6.0 have none, and use the web. */
export function tlsSettings(env: Record<string, string | undefined> = process.env): TlsSettings {
  const method: TlsMethod = env.FLYTOWER_TLS === 'dns' ? 'dns' : 'http'
  return {
    method,
    provider: method === 'dns' ? env.FLYTOWER_DNS_PROVIDER || null : null,
    wildcard: method === 'dns' ? env.FLYTOWER_TLS_WILDCARD || null : null,
  }
}

/** The installer command that keeps this machine as it is, ready to change one option. */
export function installerCommand(domain: string, s: TlsSettings): string {
  const parts = ['curl -fsSL https://flytower.dev/install.sh | sudo bash -s --', '--domain', domain]
  if (s.method === 'dns') {
    parts.push('--tls dns', '--dns-provider', s.provider ?? '<provider>')
    if (s.wildcard) parts.push('--wildcard', s.wildcard)
  } else {
    parts.push('--tls http')
  }
  return parts.join(' ')
}

export interface CertificateInfo {
  issuer: string
  /** ISO time it stops being valid. */
  expires: string
  /** The names it covers. */
  names: string[]
}

/** Reads what a certificate covers and who issued it. */
export function describeCertificate(cert: PeerCertificate): CertificateInfo | null {
  if (!cert?.valid_to) return null
  const expires = new Date(cert.valid_to)
  if (Number.isNaN(expires.getTime())) return null
  const names = (cert.subjectaltname ?? '')
    .split(',')
    .map((n) => n.trim())
    .filter((n) => n.startsWith('DNS:'))
    .map((n) => n.slice(4))
  const issuer = [cert.issuer?.O, cert.issuer?.CN].filter(Boolean).join(' ') || 'Unknown'
  return { issuer, expires: expires.toISOString(), names }
}

/**
 * Asks Caddy on this machine for the certificate it serves for `name`, as a visitor would
 * see it. The panel can't read Caddy's storage, and doesn't need to. `null` when Caddy isn't
 * answering on 443 or has no certificate for the name yet.
 */
export function servedCertificate(
  name: string,
  { host = '127.0.0.1', port = 443, timeoutMs = 3000 } = {},
): Promise<CertificateInfo | null> {
  return new Promise((resolve) => {
    let done = false
    const finish = (v: CertificateInfo | null) => {
      if (done) return
      done = true
      socket.destroy()
      resolve(v)
    }
    // Only reading what's offered, so it isn't checked here; the page says whether it's trusted.
    const socket = connect({ host, port, servername: name, rejectUnauthorized: false }, () =>
      finish(describeCertificate(socket.getPeerCertificate())),
    )
    socket.setTimeout(timeoutMs, () => finish(null))
    socket.on('error', () => finish(null))
  })
}

/** The DNS host's name for people. */
export function providerLabel(id: string | null): string | null {
  if (!id) return null
  return dnsProviders.has(id) ? (dnsProviders.get(id).label ?? id) : id
}
