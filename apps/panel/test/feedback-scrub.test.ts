import { describe, expect, test } from 'bun:test'
import { Scrubber, scrub } from '../server/feedback/scrub'

const ctx = {
  domains: ['panel.mc.example.org', 'mc.example.org'],
  servers: [
    { name: 'survival', displayName: 'Lakeside Survival' },
    { name: 'survival-2', displayName: null },
    { name: 'creative', displayName: 'Creative' },
  ],
  players: [
    { name: 'Notch', uuid: '069a79f4-44e9-4726-a5be-fca90e38aaf5' },
    { name: 'jeb_', uuid: '853c80ef-3c37-49fd-aa49-938b674adae6' },
  ],
}

describe('the panel domain and hostnames', () => {
  test('become <panel-domain>, with anything under them', () => {
    expect(scrub('https://panel.mc.example.org/servers', ctx)).toBe(
      'https://<panel-domain>/servers',
    )
    expect(scrub('join survival.mc.example.org:25565', ctx)).toBe('join <panel-domain>:25565')
  })

  test('take the panel domain’s parent along, but never a shared suffix', () => {
    expect(scrub('see map.example.org', { domains: ['panel.example.org'] })).toBe(
      'see <panel-domain>',
    )
    expect(scrub('see bbc.co.uk', { domains: ['example.co.uk'] })).toBe('see bbc.co.uk')
  })

  test('leave other domains alone', () => {
    expect(scrub('from api.modrinth.com', ctx)).toBe('from api.modrinth.com')
    expect(scrub('not panel.mc.example.organic', ctx)).toBe('not panel.mc.example.organic')
  })
})

describe('IP addresses', () => {
  test('IPv4 becomes <ip>, keeping a port', () => {
    expect(scrub('/203.0.113.7:51234 logged in')).toBe('/<ip>:51234 logged in')
    expect(scrub('from 10.0.0.1.')).toBe('from <ip>.')
  })

  test('versions and impossible addresses are not IPs', () => {
    expect(scrub('Minecraft 1.21.4 on Java 21.0.5')).toBe('Minecraft 1.21.4 on Java 21.0.5')
    expect(scrub('build 1.2.3.4.5 and 300.1.1.1')).toBe('build 1.2.3.4.5 and 300.1.1.1')
  })

  test('IPv6 becomes <ip>, but times and code paths stay', () => {
    expect(scrub('[2001:db8::1]:25565 and fe80::a1b2 and ::ffff:192.0.2.1')).toBe(
      '[<ip>]:25565 and <ip> and <ip>',
    )
    expect(scrub('2001:0db8:85a3:0000:0000:8a2e:0370:7334')).toBe('<ip>')
    expect(scrub('[10:52:42] flytower_agent::handlers::disk dead::beef')).toBe(
      '[10:52:42] flytower_agent::handlers::disk dead::beef',
    )
  })
})

describe('email addresses', () => {
  test('become <email>', () => {
    expect(scrub('invite sent to sam.smith+mc@example.com today')).toBe(
      'invite sent to <email> today',
    )
  })
})

describe('secrets', () => {
  test('Flytower API keys', () => {
    expect(scrub('key fty_abc1234567_' + 'x'.repeat(43) + ' used')).toBe('key <secret> used')
  })

  test('bearer and bot tokens', () => {
    expect(scrub('Authorization: Bearer eyJhbGciOi.J9abc')).toBe('Authorization: Bearer <secret>')
    expect(scrub('Bot MTA5ODc2NTQzMjE.abc.def')).toBe('Bot <secret>')
  })

  test('Discord webhook URLs', () => {
    expect(scrub('posting to https://discord.com/api/webhooks/1234567890/AbC-dEf_123 failed')).toBe(
      'posting to <secret> failed',
    )
    expect(scrub('https://canary.discordapp.com/api/v10/webhooks/1/x')).toBe('<secret>')
  })

  test('S3 access key ids', () => {
    expect(scrub('id AKIAIOSFODNN7EXAMPLE rejected')).toBe('id <secret> rejected')
  })

  test('passwords in URLs', () => {
    expect(scrub('s3://admin:hunter2@bucket.example.net/x')).toBe(
      's3://<secret>@bucket.example.net/x',
    )
  })

  test('anything after key=, token= or secret=, and quoted JSON keys', () => {
    expect(scrub('GET /x?token=abc123&page=2')).toBe('GET /x?token=<secret>&page=2')
    expect(scrub('secret_access_key = wJalrXUtnFEMI rcon.password=pw')).toBe(
      'secret_access_key = <secret> rcon.password=<secret>',
    )
    expect(scrub('{"apiKey": "abc", "name": "x"}')).toBe('{"apiKey": "<secret>", "name": "x"}')
  })
})

describe('players', () => {
  test('names and UUIDs become numbered players, the same one for the same person', () => {
    const s = new Scrubber(ctx)
    expect(s.scrub('Notch joined, then jeb_ joined')).toBe(
      '<player-1> joined, then <player-2> joined',
    )
    expect(s.scrub('UUID of player notch is 069a79f444e94726a5befca90e38aaf5')).toBe(
      'UUID of player <player-1> is <player-1>',
    )
    expect(s.scrub('853c80ef-3c37-49fd-aa49-938b674adae6 left')).toBe('<player-2> left')
  })

  test('unknown UUIDs become <uuid>, and names inside words stay', () => {
    expect(scrub('world 123e4567-e89b-12d3-a456-426614174000 by Notchy', ctx)).toBe(
      'world <uuid> by Notchy',
    )
  })

  test('a player named like a stand-in never rewrites one', () => {
    expect(scrub('secret from 1.2.3.4', { players: [{ name: 'secret' }, { name: 'ip_' }] })).toBe(
      '<player-1> from <ip>',
    )
  })
})

describe('server names', () => {
  test('become server-1, server-2, the display name with its short name', () => {
    const s = new Scrubber(ctx)
    expect(s.scrub('Lakeside Survival (survival) and survival-2')).toBe(
      'server-1 (server-1) and server-2',
    )
    expect(s.scrub('flytower-mc@survival.service as mc-creative')).toBe(
      'flytower-mc@server-1.service as mc-server-3',
    )
  })

  test('paths keep their shape', () => {
    expect(scrub('/srv/flytower/servers/survival/logs/latest.log', ctx)).toBe(
      '/srv/flytower/servers/server-1/logs/latest.log',
    )
    expect(scrub('opened /home/matt/.config/x and /var/lib/flytower')).toBe(
      'opened /home/<user>/.config/x and /var/lib/flytower',
    )
  })
})

describe('people', () => {
  test('account names, service accounts too, become numbered people', () => {
    const s = new Scrubber({ people: ['Olive Ward', 'CI bot', 'Al'] })
    expect(s.scrub('olive ward invited someone; CI bot (key deploy) restarted it')).toBe(
      '<person-1> invited someone; <person-2> (key deploy) restarted it',
    )
    expect(s.scrub('Olive Ward again')).toBe('<person-1> again')
  })

  test('names inside words stay, and short names match only as written', () => {
    expect(scrub('Oliver and Al, not al or Alan', { people: ['Olive', 'Al'] })).toBe(
      'Oliver and <person-1>, not al or Alan',
    )
  })
})
