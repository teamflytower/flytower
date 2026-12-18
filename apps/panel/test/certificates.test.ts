import { describe, expect, it } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  describeCertificate,
  installerCommand,
  servedCertificate,
  tlsSettings,
} from '../server/certificates'
import { certificateDnsHosts } from '../server/dns-providers'

const repo = join(import.meta.dir, '../../..')
const installer = join(repo, 'installer/install.sh')
const script = await Bun.file(installer).text()

/** Runs bash with the installer's functions loaded (nothing of the install itself runs). */
function bash(code: string): string {
  const r = Bun.spawnSync(
    ['bash', '-c', `set -euo pipefail; source "$1"; ${code}`, 'x', installer],
    {
      env: { ...process.env, FLYTOWER_INSTALLER_TEST: '1' },
    },
  )
  if (r.exitCode !== 0) throw new Error(`bash failed: ${r.stderr.toString()}`)
  return r.stdout.toString()
}

/** The Caddyfile the installer writes, as bash expands it with these settings. */
function caddyfile(provider: string, wildcard = ''): string {
  const start = 'cat >"$caddyfile" <<EOF\n'
  const body = script.slice(script.indexOf(start) + start.length)
  const heredoc = body.slice(0, body.indexOf('\nEOF\n') + 1)
  return bash(`
    domain=panel.example.com PANEL_PORT=3000
    acme_dns="$(acme_dns_option ${provider || '""'})"
    [[ -z "$acme_dns" ]] || acme_dns+=$'\\n'
    wildcard_site="$(wildcard_site "${wildcard}" 3000)"
    [[ -z "$wildcard_site" ]] || wildcard_site+=$'\\n'
    cat <<EOF
${heredoc}EOF`)
}

const installerProviders = /^dns_providers="(.*)"$/m.exec(script)![1]!.split(' ')

describe('DNS hosts for certificates', () => {
  it('match between the installer, the DNS helpers and the Caddy build', async () => {
    const hosts = certificateDnsHosts()
    expect(hosts.map((h) => h.id)).toEqual(installerProviders)
    const main = await Bun.file(join(repo, 'go/caddy/main.go')).text()
    const modules = [...main.matchAll(/"github\.com\/caddy-dns\/([a-z0-9]+)"/g)].map((m) => m[1]!)
    expect(hosts.map((h) => h.certificates.caddyModule).sort()).toEqual(modules.sort())
    for (const h of hosts) {
      expect(bash(`dns_env_names ${h.id}`).trim().split('\n')).toEqual(h.certificates.env)
      for (const name of h.certificates.env)
        expect(bash(`dns_env_prompt ${name}`).trim()).not.toBe('')
    }
  })

  it('only reads settings the installer saves', () => {
    for (const h of certificateDnsHosts()) {
      const used = [...bash(`acme_dns_option ${h.id}`).matchAll(/\{env\.([A-Z0-9_]+)\}/g)].map(
        (m) => m[1]!,
      )
      const saved = [...h.certificates.env, ...(h.id === 'acmedns' ? ['ACMEDNS_SUBDOMAIN'] : [])]
      expect(used.length).toBeGreaterThan(0)
      for (const name of used) expect(saved).toContain(name)
    }
  })
})

describe('the Caddyfile', () => {
  it('is unchanged with --tls http', () => {
    const http = caddyfile('')
    expect(http).not.toContain('acme_dns')
    expect(http).not.toContain('*.')
    expect(http).toContain(
      '\ton_demand_tls {\n\t\task http://127.0.0.1:3000/api/public/tls-ask\n\t}\n}\n',
    )
    expect(http).toContain('reverse_proxy 127.0.0.1:3000\n}\n\nhttps:// {')
  })

  it('proves every name through DNS with --tls dns, and adds a wildcard site', () => {
    const dns = caddyfile('cloudflare', 'example.com')
    expect(dns).toContain(
      '\t\task http://127.0.0.1:3000/api/public/tls-ask\n\t}\n\tacme_dns cloudflare {env.CLOUDFLARE_API_TOKEN}\n}\n',
    )
    expect(dns).toContain(
      '\n*.example.com {\n\tencode zstd gzip\n\treverse_proxy 127.0.0.1:3000\n}\n\nhttps:// {',
    )
    expect(caddyfile('desec')).toContain(
      '\tacme_dns desec {\n\t\ttoken {env.DESEC_TOKEN}\n\t}\n}\n',
    )
  })

  // Set CADDY_DNS_BIN to a build of go/caddy to check every variant with Caddy itself.
  it.skipIf(!process.env.CADDY_DNS_BIN)('is accepted by Caddy for every DNS host', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'caddyfile-'))
    for (const id of installerProviders) {
      const file = join(dir, `${id}.Caddyfile`)
      await Bun.write(file, caddyfile(id, 'example.com'))
      const r = Bun.spawnSync(
        [process.env.CADDY_DNS_BIN!, 'adapt', '--config', file, '--adapter', 'caddyfile'],
        { stderr: 'pipe' },
      )
      expect({ id, ok: r.exitCode === 0, err: r.stderr.toString().slice(-300) }).toMatchObject({
        id,
        ok: true,
      })
    }
  })
})

describe('private addresses', () => {
  const isPrivate = (ip: string) =>
    bash(`is_private_ip ${ip} && echo yes || echo no`).trim() === 'yes'
  /** Whether the installer counts a name as private when getent answers with these. */
  const nameIsPrivate = (...ips: string[]) =>
    bash(
      `getent() { printf '%s STREAM x\\n' ${ips.map((i) => `'${i}'`).join(' ')}; }
       name_is_private panel.example.com && echo yes || echo no`,
    ).trim() === 'yes'

  it('knows local networks and VPNs', () => {
    for (const ip of [
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.20',
      '100.64.0.1',
      '100.101.102.103',
      'fd7a:115c:a1e0::1',
      'fc00::1',
      'FD00::2',
    ])
      expect([ip, isPrivate(ip)]).toEqual([ip, true])
  })

  it('treats everything else as public', () => {
    for (const ip of [
      '203.0.113.7',
      '172.32.0.1',
      '172.15.0.1',
      '100.128.0.1',
      '192.169.0.1',
      '8.8.8.8',
      '2a01:4f8::1',
      'fec0::1',
    ])
      expect([ip, isPrivate(ip)]).toEqual([ip, false])
  })

  it('ignores loopback and link-local answers, such as /etc/hosts gives for the machine', () => {
    expect(nameIsPrivate('127.0.1.1', '203.0.113.7')).toBe(false)
    expect(nameIsPrivate('127.0.1.1')).toBe(false)
    expect(nameIsPrivate('::1', 'fe80::1')).toBe(false)
    expect(nameIsPrivate('127.0.1.1', '100.101.102.103')).toBe(true)
    expect(nameIsPrivate('192.168.1.20', 'fd00::2')).toBe(true)
    expect(nameIsPrivate('192.168.1.20', '2a01:4f8::1')).toBe(false)
    expect(nameIsPrivate()).toBe(false)
  })
})

describe('choosing the method on a re-run', () => {
  /** Runs resolve_tls with these options over this saved panel.env; "error: …" if it stops. */
  function resolve(options: Record<string, string>, saved = ''): string {
    const set = Object.entries(options)
      .map(([k, v]) => `${k}='${v}'`)
      .join(' ')
    return bash(`
      die() { echo "error: $1"; exit 0; }
      env_file="$(mktemp)"; printf '%s' '${saved}' >"$env_file"
      tls="" dns_provider="" wildcard="" wildcard_given=0 with_caddy=1 ${set}
      resolve_tls "$env_file"
      echo "$tls|$dns_provider|$wildcard"`).trim()
  }
  const dnsSaved =
    'FLYTOWER_TLS=dns\nFLYTOWER_DNS_PROVIDER=cloudflare\nFLYTOWER_TLS_WILDCARD=example.com\n'

  it('defaults to the web, and keeps what was chosen last time', () => {
    expect(resolve({})).toBe('http||')
    expect(resolve({}, dnsSaved)).toBe('dns|cloudflare|example.com')
    expect(resolve({}, 'FLYTOWER_TLS=http\n')).toBe('http||')
  })

  it('goes back to the web with --tls http, whatever was saved', () => {
    expect(resolve({ tls: 'http' }, dnsSaved)).toBe('http||')
  })

  it('takes a DNS host or wildcard on its own as --tls dns', () => {
    expect(resolve({ dns_provider: 'desec' })).toBe('dns|desec|')
    expect(resolve({ dns_provider: 'desec' }, 'FLYTOWER_TLS=http\n')).toBe('dns|desec|')
    expect(resolve({ dns_provider: 'desec' }, dnsSaved)).toBe('dns|desec|example.com')
    expect(resolve({ wildcard: '', wildcard_given: '1' }, dnsSaved)).toBe('dns|cloudflare|')
  })

  it('stops on options that don’t go together', () => {
    expect(resolve({ tls: 'dns' })).toStartWith('error: --tls dns needs --dns-provider')
    expect(resolve({ tls: 'http', dns_provider: 'desec' })).toStartWith(
      'error: --dns-provider goes',
    )
    expect(resolve({ tls: 'dns', dns_provider: 'godaddy' })).toStartWith(
      'error: --dns-provider should',
    )
  })
})

describe('certificate settings', () => {
  it('reads the installer’s choice, defaulting to the web', () => {
    expect(tlsSettings({})).toEqual({ method: 'http', provider: null, wildcard: null })
    expect(
      tlsSettings({
        FLYTOWER_TLS: 'dns',
        FLYTOWER_DNS_PROVIDER: 'desec',
        FLYTOWER_TLS_WILDCARD: 'example.com',
      }),
    ).toEqual({ method: 'dns', provider: 'desec', wildcard: 'example.com' })
    expect(tlsSettings({ FLYTOWER_TLS: 'http', FLYTOWER_DNS_PROVIDER: 'desec' }).provider).toBe(
      null,
    )
  })

  it('gives the installer command that keeps the machine as it is', () => {
    expect(installerCommand('panel.example.com', tlsSettings({}))).toEndWith(
      '--domain panel.example.com --tls http',
    )
    expect(
      installerCommand(
        'panel.example.com',
        tlsSettings({
          FLYTOWER_TLS: 'dns',
          FLYTOWER_DNS_PROVIDER: 'cloudflare',
          FLYTOWER_TLS_WILDCARD: 'example.com',
        }),
      ),
    ).toEndWith('--tls dns --dns-provider cloudflare --wildcard example.com')
  })

  it('describes a certificate', () => {
    expect(
      describeCertificate({
        valid_to: 'Mar 18 12:00:00 2027 GMT',
        subjectaltname: 'DNS:panel.example.com, DNS:*.example.com, IP Address:10.0.0.1',
        issuer: { O: "Let's Encrypt", CN: 'R12' },
      } as never),
    ).toEqual({
      issuer: "Let's Encrypt R12",
      expires: '2027-03-18T12:00:00.000Z',
      names: ['panel.example.com', '*.example.com'],
    })
    expect(describeCertificate({} as never)).toBeNull()
  })

  it('finds no certificate when nothing answers', async () => {
    expect(await servedCertificate('panel.example.com', { port: 1, timeoutMs: 500 })).toBeNull()
  })
})
