/**
 * DNS helpers: the ways Flytower can see, and later change, a hostname's records. The one
 * built in, `manual`, only reads public DNS: it shows people the records to add and checks
 * them. A helper that talks to a DNS host's API adds `upsert` and `remove`, and callers then
 * use it without knowing which host it is.
 */
import { publicLookup, type Lookup, type RecordType } from './dns'
import { Registry } from './registry'

/** A record a helper can write: the ones servers need, plus TXT for certificate checks. */
export interface DnsRecord {
  type: RecordType | 'TXT'
  name: string
  value: string
}

/**
 * How Caddy uses a DNS host for certificates through DNS-01 (installer `--tls dns`): its Caddy
 * module (go/caddy) and the settings it reads from the installer's caddy-dns.env. The
 * installer's list of DNS hosts must equal the helpers that have this; a test checks.
 */
export interface CertificateSupport {
  /** The Caddy module, dns.providers.<module>. */
  caddyModule: string
  /** Environment variables the installer asks for. */
  env: string[]
}

export interface DnsProvider {
  readonly id: string
  /** The DNS host's name, for people. */
  readonly label?: string
  /** Set when Caddy can get certificates through this DNS host. */
  readonly certificates?: CertificateSupport
  /** How to read what's live, without the machine's own cache hiding changes. */
  lookup(): Lookup
  /** Creates the record, or changes it if one of that type and name exists. */
  upsert?(record: DnsRecord): Promise<void>
  /** Removes the record; does nothing if it isn't there. */
  remove?(record: DnsRecord): Promise<void>
}

/** Whether Flytower can change records through this helper, or people add them by hand. */
export function canWrite(
  p: DnsProvider,
): p is DnsProvider & Required<Pick<DnsProvider, 'upsert' | 'remove'>> {
  return typeof p.upsert === 'function' && typeof p.remove === 'function'
}

export const manualDns: DnsProvider = {
  id: 'manual',
  lookup: publicLookup,
}

export const dnsProviders = new Registry<DnsProvider>('DNS helper')
dnsProviders.register(manualDns)

/**
 * DNS hosts Caddy can prove names through. They read public DNS like the manual helper; none
 * changes records yet, so people still add server hostnames' records by hand.
 */
const certificateHosts: (DnsProvider & { certificates: CertificateSupport })[] = [
  {
    id: 'cloudflare',
    label: 'Cloudflare',
    lookup: publicLookup,
    certificates: { caddyModule: 'cloudflare', env: ['CLOUDFLARE_API_TOKEN'] },
  },
  {
    id: 'desec',
    label: 'deSEC',
    lookup: publicLookup,
    certificates: { caddyModule: 'desec', env: ['DESEC_TOKEN'] },
  },
  {
    id: 'route53',
    label: 'Amazon Route 53',
    lookup: publicLookup,
    certificates: {
      caddyModule: 'route53',
      env: ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'],
    },
  },
  {
    id: 'porkbun',
    label: 'Porkbun',
    lookup: publicLookup,
    certificates: { caddyModule: 'porkbun', env: ['PORKBUN_API_KEY', 'PORKBUN_API_SECRET_KEY'] },
  },
  {
    id: 'acmedns',
    label: 'acme-dns (any DNS host, through one CNAME record)',
    lookup: publicLookup,
    certificates: {
      caddyModule: 'acmedns',
      env: ['ACMEDNS_USERNAME', 'ACMEDNS_PASSWORD', 'ACMEDNS_FULLDOMAIN', 'ACMEDNS_SERVER_URL'],
    },
  },
]
for (const host of certificateHosts) dnsProviders.register(host)

/** The DNS hosts Caddy can get certificates through, in the installer's order. */
export function certificateDnsHosts(): (DnsProvider & { certificates: CertificateSupport })[] {
  return dnsProviders
    .list()
    .filter((p): p is DnsProvider & { certificates: CertificateSupport } => !!p.certificates)
}

/** The helper in use. There is no setting yet, so it's always the manual one. */
export function currentDns(): DnsProvider {
  return dnsProviders.get('manual')
}
