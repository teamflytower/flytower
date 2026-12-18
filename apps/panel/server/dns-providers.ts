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

export interface DnsProvider {
  readonly id: string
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

/** The helper in use. There is no setting yet, so it's always the manual one. */
export function currentDns(): DnsProvider {
  return dnsProviders.get('manual')
}
