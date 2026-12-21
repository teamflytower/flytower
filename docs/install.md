---
description: 'Install the Flytower Minecraft server panel on Ubuntu 24.04+ or Debian 12+ with one command. What you need, installer options and first sign-in.'
section: Getting started
order: 2
---

# Installing Flytower

Flytower installs on a fresh **Ubuntu 24.04+** or **Debian 12+** server (amd64 or arm64). The installer sets up the panel only. Java and Minecraft are installed later, from the panel, when you create a server.

You need:

- A VPS with at least 4 GB of RAM (8 GB if you want more than one server running). [Choosing a VPS](choosing-a-vps.md) helps you pick one.
- A domain name you can add a DNS record to, for the panel itself (for example `panel.example.com`). Passkeys only work over HTTPS on a real name, and Flytower gets the certificate for you.

## Option A: Hetzner Cloud, no SSH at all

1. **Pick a setup token.** Any long random string, for example from a password manager. You'll type it into the panel once.
2. In the Hetzner Cloud console, create a server:
   - **Image:** Ubuntu 24.04
   - **Type:** CPX22 or larger (CPX32 for a few servers). The older CPX21 and CPX31 are now only sold in the US.
   - **Networking:** keep a public IPv4
   - **Cloud config:** paste this, with your domain and token:

     ```yaml
     #cloud-config
     runcmd:
       - curl -fsSL https://github.com/teamflytower/flytower/releases/latest/download/install.sh | bash -s -- --domain panel.example.com --setup-token YOUR-SETUP-TOKEN
     ```

3. Once the server shows its IPv4 address, add a DNS **A record** for your panel domain pointing at it. If your DNS is on Cloudflare, leave it **DNS only** (grey cloud).
4. Wait two or three minutes, then open `https://panel.example.com`. If the certificate isn't ready yet, give it another minute: Caddy keeps retrying once DNS resolves.
5. Open the setup link the installer prints (or enter the setup token), create your passkey, and save your recovery codes.

## Option B: an existing server over SSH

```sh
curl -fsSL https://flytower.dev/install.sh | sudo bash -s -- --domain panel.example.com
```

`flytower.dev/install.sh` just redirects to the latest release's installer on GitHub. If you'd rather fetch it from GitHub yourself, this does the same:

```sh
curl -fsSL https://github.com/teamflytower/flytower/releases/latest/download/install.sh \
  | sudo bash -s -- --domain panel.example.com
```

The installer prints a setup link and a setup token at the end. Open the link to go straight to creating your passkey, or open the panel and type the token if the link won't open where you are (on another device, say). Either works once, within 24 hours. Lost them before finishing setup? Run the same command again for new ones. It keeps the version you have.

After setup, the **Servers** page offers ways to start your [first server](first-server.md) and a **Getting started** list: create a server, give servers an [address](addresses.md), [invite people](people.md), get [alerts](notifications.md) and keep [backups off the machine](backups.md). Each item ticks itself once it's set up. Only people who can change the system see it, and **Hide** puts it away for you.

## What the installer does

- Unpacks the release (which includes its own Bun runtime) into `/opt/flytower/releases/<version>` and points `/opt/flytower/current` at it.
- Creates a `flytower` system user for the panel. The panel never runs as root; a small root helper (`flytower-agent`) does the handful of things that need it.
- Installs Caddy for HTTPS, and opens 80, 443 and your SSH port with ufw (with `--tls dns`, only 443, and on a private address only to local networks; see [below](#behind-nat-or-on-a-private-network)). It asks `sshd` which port SSH uses (22 if it can't tell) and says which it opened. Minecraft ports are opened per server as you create them.
- Stores data in `/var/lib/flytower`, configuration in `/etc/flytower`, and servers in `/srv/flytower/servers/<name>`.

Running the installer again keeps your data, secret and servers. On a box that already has Flytower, it also keeps the installed version, whichever channel it came from, unless you pass `--version`, `--pr` or `--tarball`. To update, use **System → Updates** in the panel (or `--version latest` for the newest release). If the version you pick is older than the one installed, the installer first saves a copy of the panel's database in `/var/lib/flytower-agent/db-backups/`.

The installer checks the release's signature before installing anything, and prints "Release signature checked" when it matches. Releases before 1.0 are marked as pre-releases on GitHub, so the `latest` links above skip them. To install one, use the versioned link from its release notes.

### Options

| Option                  | Meaning                                                                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--domain <host>`       | The panel's address. Required.                                                                                                                                      |
| `--version <version>`   | Install a specific release, such as `--version 2026.12.1`. `--version latest` is the newest one. A fresh install defaults to that; a re-run keeps what's installed. |
| `--beta`                | Does the same as leaving it out, since the Beta channel has ended. Kept so older instructions still work.                                                           |
| `--setup-token <text>`  | Use this setup token instead of generating one.                                                                                                                     |
| `--tarball <file>`      | Install from a release tarball already on the machine. Its signature isn't checked, so only use one you trust.                                                      |
| `--pr <number>`         | Install the signed test build of that pull request. For testing only.                                                                                               |
| `--no-caddy`            | Skip Caddy if you run your own HTTPS proxy (point it at `127.0.0.1:3000`).                                                                                          |
| `--no-firewall`         | Leave ufw alone.                                                                                                                                                    |
| `--tls http\|dns`       | How Caddy gets certificates: over the web (`http`, the default) or with a DNS record (`dns`). See below.                                                            |
| `--dns-provider <name>` | With `--tls dns`: `cloudflare`, `desec`, `route53`, `porkbun` or `acmedns`.                                                                                         |
| `--wildcard <domain>`   | With `--tls dns`: also get one certificate for `*.<domain>`, shared by server addresses under it. `--wildcard ""` stops.                                            |

## Behind NAT or on a private network

Normally Caddy proves to Let's Encrypt that the panel's name is yours by answering on ports 80 and 443 from the internet. A machine at home behind a router, on a private address, or on a VPN like Tailscale can't be reached that way. With `--tls dns`, Caddy proves it with a temporary DNS record instead, so the panel still gets a normal trusted certificate and passkeys work.

```sh
curl -fsSL https://flytower.dev/install.sh | sudo bash -s -- --domain panel.example.com \
  --tls dns --dns-provider cloudflare
```

The installer asks for the DNS host's token on the terminal and saves it where only root can read it (`/etc/flytower/caddy-dns.env`); Caddy reads it from there. It never goes on the command line or in the Caddyfile. For an unattended install, pass it in the environment instead, such as `sudo CLOUDFLARE_API_TOKEN=... bash -s -- ...`. Running the installer again keeps the method and token; give the option or variable again to change them.

Give each token as little as it needs:

| `--dns-provider` | What to give it                                                                                                                                                                                                                                                                                                                               |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cloudflare`     | An API token with **Zone → DNS → Edit** for the one zone (`CLOUDFLARE_API_TOKEN`).                                                                                                                                                                                                                                                            |
| `desec`          | A token limited to the one domain (`DESEC_TOKEN`).                                                                                                                                                                                                                                                                                            |
| `route53`        | An IAM user's keys with `route53:ChangeResourceRecordSets` and `route53:ListResourceRecordSets` on the one hosted zone, plus `route53:ListHostedZonesByName` and `route53:GetChange` (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`).                                                                                                          |
| `porkbun`        | An API key and secret, with API access turned on for the domain (`PORKBUN_API_KEY`, `PORKBUN_API_SECRET_KEY`).                                                                                                                                                                                                                                |
| `acmedns`        | For any other DNS host. Register an account on an [acme-dns](https://github.com/joohoi/acme-dns) server, then add one CNAME record: `_acme-challenge.panel.example.com` pointing at the account's `fulldomain`. Caddy only ever changes that one record (`ACMEDNS_USERNAME`, `ACMEDNS_PASSWORD`, `ACMEDNS_FULLDOMAIN`, `ACMEDNS_SERVER_URL`). |

**Server addresses.** Servers' own addresses (their public status pages) get certificates the same way, each the first time someone visits. With `--wildcard example.com`, Caddy instead gets one certificate for `*.example.com` straight away, so `survival.example.com` and any other server address under it needs none of its own, and the names don't appear one by one in public certificate logs. With `acmedns`, add the same CNAME for `_acme-challenge.example.com` too.

**Firewall.** Port 80 isn't needed and isn't opened. If the panel's name points at a private address (10.x, 172.16–31.x, 192.168.x, Tailscale's 100.64–127.x, or a private IPv6 address), port 443 is only opened to those networks. A name on a private address can't get a certificate over the web, so the installer stops and suggests `--tls dns` if you leave it out.

**Caddy.** Stock Caddy has no DNS modules, so with `--tls dns` the installer puts Flytower's own build of Caddy in place, signed like the rest of the release, and keeps it updated with Flytower. The Caddy package stays installed for its service; its binary is moved aside with `dpkg-divert` so package updates can't swap it back. `--tls http` puts the packaged one back.

**System → Addresses** shows the method in use and the certificate Caddy is serving now.

## Troubleshooting

- **The page doesn't load:** check DNS points at the server (`dig +short panel.example.com`), and that ports 80 and 443 are allowed in any provider firewall (with `--tls dns`, only 443, and only from where you'll open the panel).
- **No certificate with `--tls dns`:** `journalctl -u caddy -n 50` says what the DNS host answered. Usually the token can't edit that zone.
- **Logs:** `journalctl -u flytower-panel -u flytower-agent -n 100`, and `journalctl -u flytower-mc@<name>` for a server.

More in [Troubleshooting](troubleshooting.md). Next: [your first server](first-server.md).
