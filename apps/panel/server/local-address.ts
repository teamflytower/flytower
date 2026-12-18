/** Telling addresses on this machine or a private network apart from public ones. */
import { isIP } from 'node:net'

/**
 * Whether an address is on this machine or a private network: loopback, private, link-local,
 * shared (CGNAT), unique-local, multicast or unspecified, in IPv4 or IPv6. IPv4 inside IPv6
 * (`::ffff:a.b.c.d`, and the hex `::ffff:XXXX:XXXX` that `new URL()` writes, plus the old
 * IPv4-compatible `::a.b.c.d`) is checked as the IPv4 address it carries. Anything that isn't
 * an address counts as local, so a caller can't be tricked by something it didn't expect.
 */
export function isLocalAddress(ip: string): boolean {
  const v = isIP(ip)
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number) as [number, number]
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    )
  }
  if (v === 6) {
    const s = ip.toLowerCase()
    const inner = embeddedIpv4(s)
    if (inner) return isLocalAddress(inner)
    return (
      s === '::' ||
      s === '::1' ||
      /^f[cd]/.test(s) || // unique local
      /^fe[89ab]/.test(s) || // link-local
      s.startsWith('ff') // multicast
    )
  }
  return true
}

/** The IPv4 address inside an IPv4-mapped or IPv4-compatible IPv6 address, if there is one. */
function embeddedIpv4(s: string): string | null {
  const dotted = /^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(s)
  if (dotted) return dotted[1]!
  const hex = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(s)
  if (!hex) return null
  const hi = parseInt(hex[1]!, 16)
  const lo = parseInt(hex[2]!, 16)
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
}
