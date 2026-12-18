#!/usr/bin/env bash
# Flytower installer. Safe to run again: it keeps secrets and data, and on a machine that
# already has Flytower it keeps the installed version unless an option picks another one.
#
#   curl -fsSL https://github.com/teamflytower/flytower/releases/download/v<version>/install.sh \
#     | sudo bash -s -- --domain panel.example.com
#
set -euo pipefail

REPO="teamflytower/flytower"
PREFIX="/opt/flytower"
# Releases are signed with this key (installer/release-key.pem; a test keeps them equal).
RELEASE_KEY="$(cat <<'KEY'
-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAvYI8I2s8fiJ85JYPWsQCU56IZCNqHv+jJB3CqjERe+U=
-----END PUBLIC KEY-----
KEY
)"
# Pull request test builds are signed with a separate key (installer/pr-key.pem), which only
# --pr trusts. The updater never trusts it, so a test build can't pass for a release.
PR_KEY="$(cat <<'PRKEY'
-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEARens+6YMMUYUcBgRJxsKV2YNzFxu2a5ZCg5R3GeT7rA=
-----END PUBLIC KEY-----
PRKEY
)"
STATE_DIR="/var/lib/flytower"
CONFIG_DIR="/etc/flytower"
SERVERS_DIR="/srv/flytower/servers"
SYSTEMD_DIR="/etc/systemd/system"
PANEL_PORT=3000

domain=""
version="latest"
version_given=0
pr=""
beta=0
tarball=""
setup_token=""
with_caddy=1
with_firewall=1
# How Caddy proves the domain is ours: over ports 80 and 443 (http), or with a DNS record (dns).
tls=""
dns_provider=""
wildcard=""
wildcard_given=0
# The DNS hosts --tls dns supports. Each is a Caddy module in go/caddy and a DNS helper in
# apps/panel/server/dns-providers.ts; tests keep the three lists equal. Keep this on one line.
dns_providers="cloudflare desec route53 porkbun acmedns"
CADDY_DNS_ENV="/etc/flytower/caddy-dns.env"
CADDY_DROP_IN="/etc/systemd/system/caddy.service.d/flytower-dns.conf"

say() { printf '\033[1;33m==>\033[0m %s\n' "$*"; }
die() {
  printf '\033[1;31merror:\033[0m %s\n' "$*" >&2
  exit 1
}

# Compares two versions like packages/protocol/src/versions.ts: prints -1, 0 or 1. A
# pre-release sorts before its release; pre-release parts compare as semver does.
vercmp() {
  local a="${1#v}" b="${2#v}" ap="" bp="" i x y
  [[ "$a" == *-* ]] && ap="${a#*-}"
  [[ "$b" == *-* ]] && bp="${b#*-}"
  local -a an bn apn bpn
  IFS=. read -r -a an <<<"${a%%-*}"
  IFS=. read -r -a bn <<<"${b%%-*}"
  for i in 0 1 2; do
    x="${an[i]:-0}" y="${bn[i]:-0}"
    [[ "$x" =~ ^[0-9]+$ ]] || x=0
    [[ "$y" =~ ^[0-9]+$ ]] || y=0
    if ((10#$x < 10#$y)); then echo -1; return; fi
    if ((10#$x > 10#$y)); then echo 1; return; fi
  done
  if [[ "$ap" == "$bp" ]]; then echo 0; return; fi
  if [[ -z "$ap" ]]; then echo 1; return; fi
  if [[ -z "$bp" ]]; then echo -1; return; fi
  IFS=. read -r -a apn <<<"$ap"
  IFS=. read -r -a bpn <<<"$bp"
  for ((i = 0; i < ${#apn[@]} || i < ${#bpn[@]}; i++)); do
    if ((i >= ${#apn[@]})); then echo -1; return; fi
    if ((i >= ${#bpn[@]})); then echo 1; return; fi
    x="${apn[i]}" y="${bpn[i]}"
    [[ "$x" == "$y" ]] && continue
    if [[ "$x" =~ ^[0-9]+$ && "$y" =~ ^[0-9]+$ ]]; then
      if ((10#$x < 10#$y)); then echo -1; else echo 1; fi
    elif [[ "$x" =~ ^[0-9]+$ ]]; then
      echo -1
    elif [[ "$y" =~ ^[0-9]+$ ]]; then
      echo 1
    elif [[ "$x" < "$y" ]]; then
      echo -1
    else
      echo 1
    fi
    return
  done
  echo 0
}

# The ports sshd listens on, one per line; 22 if that can't be found out.
ssh_ports() {
  local sshd ports=""
  sshd="$(command -v sshd || echo /usr/sbin/sshd)"
  if [[ -x "$sshd" ]]; then
    ports="$("$sshd" -T 2>/dev/null | awk '$1 == "port" && $2 ~ /^[0-9]+$/ { print $2 }' | sort -un)"
  fi
  printf '%s\n' "${ports:-22}"
}

# The settings each DNS host needs, as environment variable names, one per line. Caddy reads
# them from $CADDY_DNS_ENV, so tokens never sit in the Caddyfile.
dns_env_names() {
  case "$1" in
    cloudflare) echo CLOUDFLARE_API_TOKEN ;;
    desec) echo DESEC_TOKEN ;;
    route53) printf '%s\n' AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY ;;
    porkbun) printf '%s\n' PORKBUN_API_KEY PORKBUN_API_SECRET_KEY ;;
    acmedns) printf '%s\n' ACMEDNS_USERNAME ACMEDNS_PASSWORD ACMEDNS_FULLDOMAIN ACMEDNS_SERVER_URL ;;
    *) return 1 ;;
  esac
}

# What to ask for each setting, when it isn't in the environment.
dns_env_prompt() {
  case "$1" in
    CLOUDFLARE_API_TOKEN) echo "Cloudflare API token (Zone > DNS > Edit, for this zone only)" ;;
    DESEC_TOKEN) echo "deSEC token" ;;
    AWS_ACCESS_KEY_ID) echo "AWS access key ID (allowed to change this Route 53 zone)" ;;
    AWS_SECRET_ACCESS_KEY) echo "AWS secret access key" ;;
    PORKBUN_API_KEY) echo "Porkbun API key" ;;
    PORKBUN_API_SECRET_KEY) echo "Porkbun secret API key" ;;
    ACMEDNS_USERNAME) echo "acme-dns username (from the server's /register)" ;;
    ACMEDNS_PASSWORD) echo "acme-dns password" ;;
    ACMEDNS_FULLDOMAIN) echo "acme-dns fulldomain, like 8e5700ea-a4bf-41c7-8a77-e990661dcc6a.auth.acme-dns.io" ;;
    ACMEDNS_SERVER_URL) echo "acme-dns server URL, like https://auth.acme-dns.io" ;;
  esac
}

# The global acme_dns option for the Caddyfile, indented for the global block, with a newline
# after it; nothing for --tls http.
acme_dns_option() {
  case "$1" in
    "") ;;
    cloudflare) printf '\tacme_dns cloudflare {env.CLOUDFLARE_API_TOKEN}\n' ;;
    desec) printf '\tacme_dns desec {\n\t\ttoken {env.DESEC_TOKEN}\n\t}\n' ;;
    route53)
      printf '\tacme_dns route53 {\n\t\taccess_key_id {env.AWS_ACCESS_KEY_ID}\n'
      printf '\t\tsecret_access_key {env.AWS_SECRET_ACCESS_KEY}\n\t}\n'
      ;;
    porkbun)
      printf '\tacme_dns porkbun {\n\t\tapi_key {env.PORKBUN_API_KEY}\n'
      printf '\t\tapi_secret_key {env.PORKBUN_API_SECRET_KEY}\n\t}\n'
      ;;
    acmedns)
      printf '\tacme_dns acmedns {\n\t\tusername {env.ACMEDNS_USERNAME}\n'
      printf '\t\tpassword {env.ACMEDNS_PASSWORD}\n\t\tsubdomain {env.ACMEDNS_SUBDOMAIN}\n'
      printf '\t\tserver_url {env.ACMEDNS_SERVER_URL}\n\t}\n'
      ;;
    *) return 1 ;;
  esac
}

# A site block for every name under the wildcard, so server hostnames there share one
# certificate; nothing without --wildcard.
wildcard_site() {
  [[ -n "$1" ]] || return 0
  printf '\n*.%s {\n\tencode zstd gzip\n\treverse_proxy 127.0.0.1:%s\n}\n' "$1" "$2"
}

# Whether an address is private: on a local network or a VPN (Tailscale and other CGNAT
# addresses), so nothing on the internet can reach it.
is_private_ip() {
  local ip="${1,,}" a b
  if [[ "$ip" =~ ^([0-9]+)\.([0-9]+)\.[0-9]+\.[0-9]+$ ]]; then
    a="${BASH_REMATCH[1]}" b="${BASH_REMATCH[2]}"
    ((a == 10)) && return 0
    ((a == 172 && b >= 16 && b <= 31)) && return 0
    ((a == 192 && b == 168)) && return 0
    ((a == 100 && b >= 64 && b <= 127)) && return 0
    return 1
  fi
  [[ "$ip" =~ ^f[cd][0-9a-f]{0,2}: ]]
}

# Loopback and link-local answers say nothing about where the name points for others: Debian
# and Ubuntu map the machine's own name to 127.0.1.1 in /etc/hosts, for example.
is_local_only_ip() {
  local ip="${1,,}"
  [[ "$ip" =~ ^127\. || "$ip" =~ ^169\.254\. || "$ip" == ::1 || "$ip" =~ ^fe[89ab][0-9a-f]?: ]]
}

# The networks 443 is opened to when the panel's name is private.
PRIVATE_NETS="10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 fc00::/7 fe80::/10"

# Whether every address the name resolves to is private, leaving loopback and link-local
# answers aside. False when nothing else is found.
name_is_private() {
  local ips ip found=0
  ips="$(getent ahosts "$1" 2>/dev/null | awk '{ print $1 }' | sort -u)"
  while read -r ip; do
    [[ -n "$ip" ]] || continue
    is_local_only_ip "$ip" && continue
    is_private_ip "$ip" || return 1
    found=1
  done <<<"$ips"
  [[ $found -eq 1 ]]
}

# Checks a SHA256SUMS in $work against its signature with the key in $1.
verify_sums() {
  printf '%s\n' "$1" >"$work/release-key.pem"
  base64 -d "$work/SHA256SUMS.sig" >"$work/SHA256SUMS.sig.bin" 2>/dev/null ||
    die "this release's signature is unreadable; refusing to install it"
  openssl pkeyutl -verify -pubin -inkey "$work/release-key.pem" -rawin \
    -in "$work/SHA256SUMS" -sigfile "$work/SHA256SUMS.sig.bin" >/dev/null 2>&1 ||
    die "this release's signature doesn't match Flytower's key; refusing to install it"
}

# Puts the Caddy with DNS modules from the release being installed at /usr/bin/caddy. The apt
# package stays (for its service and user); dpkg-divert moves its binary aside, so upgrades of
# the package can't put the stock one back. It's the way Caddy's docs give for custom builds.
install_caddy_dns() {
  local asset="caddy-dns-linux-$arch.tar.gz" file="" key="$RELEASE_KEY" from="" m
  command -v openssl >/dev/null || die "openssl is missing (needed to check the download's signature)"
  if [[ -n "$tarball" && "$tarball" != "$work/"* ]]; then
    # From a tarball on this machine: Caddy has to be beside it, and isn't checked either.
    file="$(dirname "$tarball")/$asset"
    [[ -f "$file" ]] || die "--tls dns needs $asset beside $tarball (it's in the same release)"
  else
    if [[ -n "${base:-}" && -f "$work/SHA256SUMS" ]]; then
      from="$base"
      [[ -n "$pr" ]] && key="$PR_KEY"
    else
      # Keeping the installed version: Caddy comes from that version's release.
      if [[ "$version" =~ -pr\.([0-9]+)\. ]]; then
        from="https://github.com/$REPO/releases/download/pr-${BASH_REMATCH[1]}"
        key="$PR_KEY"
      else
        from="https://github.com/$REPO/releases/download/v$version"
      fi
      if ! curl -fsSL -o "$work/SHA256SUMS" "$from/SHA256SUMS" ||
        ! curl -fsSL -o "$work/SHA256SUMS.sig" "$from/SHA256SUMS.sig"; then
        die "couldn't download Flytower $version's checksums to get Caddy with DNS modules"
      fi
      verify_sums "$key"
    fi
    grep -q " $asset\$" "$work/SHA256SUMS" ||
      die "Flytower $version has no Caddy with DNS modules; --tls dns needs 1.6.0 or newer"
    say "Downloading Caddy with DNS modules ($arch)"
    curl -fsSL -o "$work/$asset" "$from/$asset"
    (cd "$work" && grep " $asset\$" SHA256SUMS | sha256sum -c --quiet -) ||
      die "the Caddy download didn't match its checksum; try again"
    file="$work/$asset"
  fi
  m="$work/caddy-dns"
  mkdir -p "$m"
  tar -xzf "$file" -C "$m" --no-same-owner caddy
  grep -qx "dns.providers.$dns_provider" <<<"$("$m/caddy" list-modules 2>/dev/null)" ||
    die "that Caddy can't use $dns_provider"
  if [[ "$(dpkg-divert --truename /usr/bin/caddy)" == /usr/bin/caddy ]]; then
    dpkg-divert --quiet --local --rename --divert /usr/bin/caddy.distrib --add /usr/bin/caddy
  fi
  install -m 0755 "$m/caddy" /usr/bin/caddy.new
  mv -f /usr/bin/caddy.new /usr/bin/caddy
  # Which build is in place, so the agent's updater only fetches Caddy when it changes.
  install -d -m 0700 -o root -g root /var/lib/flytower-agent
  sha256sum "$file" | cut -d' ' -f1 >/var/lib/flytower-agent/caddy-dns.sha256
}

# Back to the packaged Caddy, after --tls dns was used before. Sets caddy_restart when there
# was anything to undo, since the running Caddy still has the old binary and token.
remove_caddy_dns() {
  if [[ "$(dpkg-divert --truename /usr/bin/caddy 2>/dev/null)" == /usr/bin/caddy.distrib ]]; then
    rm -f /usr/bin/caddy
    dpkg-divert --quiet --local --rename --remove /usr/bin/caddy
    caddy_restart=1
  fi
  if [[ -e "$CADDY_DROP_IN" || -e "$CADDY_DNS_ENV" ]]; then caddy_restart=1; fi
  rm -f "$CADDY_DROP_IN" "$CADDY_DNS_ENV" /var/lib/flytower-agent/caddy-dns.sha256
  rmdir "$(dirname "$CADDY_DROP_IN")" 2>/dev/null || true
  systemctl daemon-reload
}

# Gathers the DNS host's settings for Caddy into dns_env, before anything on the machine
# changes: from the environment if set, else the ones saved last time for the same host, else
# asked for on the terminal (which works under curl | bash).
collect_dns_env() {
  local name value prompt saved_provider="" out
  if [[ -f "$CADDY_DNS_ENV" ]]; then
    saved_provider="$(sed -n 's/^# Provider: //p' "$CADDY_DNS_ENV")"
  fi
  out="# Written by the Flytower installer for Caddy's DNS-01 checks. Root only.
# Provider: $dns_provider"
  while read -r name; do
    value="${!name:-}"
    if [[ -z "$value" && "$saved_provider" == "$dns_provider" ]]; then
      value="$(sed -n "s/^$name=//p" "$CADDY_DNS_ENV")"
    fi
    if [[ -z "$value" ]]; then
      prompt="$(dns_env_prompt "$name")"
      if [[ -r /dev/tty ]] && { : </dev/tty; } 2>/dev/null; then
        read -r -s -p "$prompt: " value </dev/tty || true
        echo >/dev/tty
      fi
      [[ -n "$value" ]] || die "--dns-provider $dns_provider needs $name: set it in the environment (sudo $name=... bash) or run this where it can ask"
    fi
    # systemd reads the file, and would treat quotes and backslashes specially.
    [[ "$value" != *[$'\n'\"\'\\]* ]] || die "$name can't hold quotes, backslashes or line breaks"
    out+=$'\n'"$name=$value"
  done < <(dns_env_names "$dns_provider")
  if [[ "$dns_provider" == acmedns ]]; then
    value="$(sed -n 's/^ACMEDNS_FULLDOMAIN=//p' <<<"$out")"
    out+=$'\n'"ACMEDNS_SUBDOMAIN=${value%%.*}"
  fi
  dns_env="$out"
}

# Saves what collect_dns_env gathered, root only, and has Caddy's service load it.
write_dns_env() {
  umask 077
  printf '%s\n' "$dns_env" >"$CADDY_DNS_ENV.new"
  chown root:root "$CADDY_DNS_ENV.new"
  chmod 0600 "$CADDY_DNS_ENV.new"
  mv -f "$CADDY_DNS_ENV.new" "$CADDY_DNS_ENV"
  umask 022
  install -d -m 0755 "$(dirname "$CADDY_DROP_IN")"
  cat >"$CADDY_DROP_IN" <<EOF
# Managed by Flytower: the DNS host's settings for certificates through DNS-01.
[Service]
EnvironmentFile=$CADDY_DNS_ENV
EOF
  systemctl daemon-reload
}

# A re-run keeps the certificate method chosen last time, unless told otherwise. Giving a DNS
# host or a wildcard on its own means --tls dns.
# $1 is the panel.env a previous install wrote, if any.
resolve_tls() {
  saved_tls="" saved_provider="" saved_wildcard=""
  if [[ -f "$1" ]]; then
    saved_tls="$(sed -n 's/^FLYTOWER_TLS=//p' "$1")"
    saved_provider="$(sed -n 's/^FLYTOWER_DNS_PROVIDER=//p' "$1")"
    saved_wildcard="$(sed -n 's/^FLYTOWER_TLS_WILDCARD=//p' "$1")"
  fi
  if [[ -z "$tls" ]]; then
    if [[ -n "$dns_provider" || -n "$wildcard" ]]; then
      tls=dns
    else
      tls="${saved_tls:-http}"
    fi
  fi
  # The saved DNS host and wildcard only carry over while the method stays dns.
  if [[ $tls == dns && $saved_tls == dns ]]; then
    [[ -n "$dns_provider" ]] || dns_provider="$saved_provider"
    [[ $wildcard_given -eq 1 ]] || wildcard="$saved_wildcard"
  fi
  case "$tls" in
    http)
      [[ -z "$dns_provider" ]] || die "--dns-provider goes with --tls dns"
      [[ -z "$wildcard" ]] || die "--wildcard goes with --tls dns"
      ;;
    dns)
      [[ $with_caddy -eq 1 ]] || die "--tls dns sets up Caddy, so it can't go with --no-caddy"
      [[ -n "$dns_provider" ]] || die "--tls dns needs --dns-provider (one of: $dns_providers)"
      [[ " $dns_providers " == *" $dns_provider "* ]] ||
        die "--dns-provider should be one of: $dns_providers"
      [[ -z "$wildcard" || "$wildcard" =~ ^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$ ]] ||
        die "--wildcard should be a domain like example.com"
      ;;
    *) die "--tls should be http or dns" ;;
  esac
}

# Copies the panel's database aside before an older release runs against it. The panel is
# stopped first so the copy is consistent; the steps below start it again.
save_database() {
  local from="$1" to="$2" dest f copied=0
  dest="/var/lib/flytower-agent/db-backups/installer-$from-to-$to-$(date +%Y%m%d-%H%M%S)"
  systemctl stop flytower-panel.service 2>/dev/null || true
  install -d -m 0700 -o root -g root /var/lib/flytower-agent /var/lib/flytower-agent/db-backups
  install -d -m 0700 -o root -g root "$dest"
  for f in flytower.db flytower.db-wal flytower.db-shm; do
    # Only plain files: never follow a link in the panel's folder.
    if [[ -f "$STATE_DIR/$f" && ! -L "$STATE_DIR/$f" ]]; then
      cp --no-dereference --preserve=mode,ownership,timestamps "$STATE_DIR/$f" "$dest/$f"
      copied=1
    fi
  done
  if [[ $copied -eq 1 ]]; then
    echo "Saved a copy of the panel's database in $dest"
  else
    rmdir "$dest"
  fi
}

usage() {
  cat <<'EOF'
Usage: install.sh --domain <host> [options]

  --domain <host>       The panel's address, e.g. panel.example.com. Its DNS must point here.
  --version <x.y.z>     Install this release instead of the latest stable one.
                        --version latest installs the latest stable one.
  --beta                Install the newest release, betas included.
  --tarball <file>      Install from a release tarball already on this machine.
  --pr <number>         Install the test build of that pull request (for testing, not for
                        real servers). It's signed with the test-build key, not the
                        release key.
  --setup-token <text>  Use this setup token instead of generating one.
  --no-caddy            Don't install or configure Caddy (bring your own HTTPS proxy).
  --tls http|dns        How Caddy gets certificates. http (the default) needs ports 80 and
                        443 open to the internet. dns proves the name with a DNS record
                        instead, so it works behind NAT or on a private network.
  --dns-provider <name> With --tls dns, where the name's DNS is: cloudflare, desec,
                        route53, porkbun or acmedns. It asks for a token, or reads it from
                        the environment (see the install docs).
  --wildcard <domain>   With --tls dns, also get one certificate for *.<domain>, so server
                        hostnames under it need none of their own. --wildcard "" stops.
  --no-firewall         Don't touch ufw.

On a machine that already has Flytower, running this again keeps the installed version: it
rewrites the settings and services and gives you a new setup token. It keeps the certificate
method and DNS token too, unless you pass --tls, --dns-provider or --wildcard. Pass --version, --beta,
--pr or --tarball to change version (--version latest for the newest stable).
Going back to an older version saves a copy of the panel's database first.
EOF
}

main() {

while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) domain="${2:-}"; shift 2 ;;
    --version) version="${2:-}"; version="${version#v}"; version_given=1; shift 2 ;;
    --tarball) tarball="${2:-}"; shift 2 ;;
    --pr) pr="${2:-}"; shift 2 ;;
    --beta) beta=1; shift ;;
    # Native builds ended in 1.5.0, when every release got the Rust agent.
    --native) die "--native has gone: every release has the Rust agent now. Use --beta or --version instead." ;;
    --setup-token) setup_token="${2:-}"; shift 2 ;;
    --no-caddy) with_caddy=0; shift ;;
    --tls) tls="${2:-}"; shift 2 ;;
    --dns-provider) dns_provider="${2:-}"; shift 2 ;;
    --wildcard) wildcard="${2:-}"; wildcard="${wildcard#\*.}"; wildcard_given=1; shift 2 ;;
    --no-firewall) with_firewall=0; shift ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; die "unknown option: $1" ;;
  esac
done

[[ -n "$domain" ]] || { usage >&2; die "--domain is required (passkeys need HTTPS on a real name)"; }
[[ "$domain" =~ ^[A-Za-z0-9.-]+$ ]] || die "--domain should be a host name like panel.example.com"
[[ -z "$pr" || "$pr" =~ ^[0-9]+$ ]] || die "--pr should be a pull request number, like 70"
[[ -n "$version" ]] || die "--version needs a version, like 1.4.1"

resolve_tls "$CONFIG_DIR/panel.env"

# ---------------------------------------------------------------- checks

[[ $EUID -eq 0 ]] || die "run this as root (sudo bash ...)"
[[ -d /run/systemd/system ]] || die "this machine isn't running systemd"

# shellcheck source=/dev/null
. /etc/os-release
case "${ID:-}" in
  ubuntu) dpkg --compare-versions "${VERSION_ID:-0}" ge 24.04 || die "Ubuntu 24.04 or newer is needed" ;;
  debian) dpkg --compare-versions "${VERSION_ID:-0}" ge 12 || die "Debian 12 or newer is needed" ;;
  *) die "only Ubuntu 24.04+ and Debian 12+ are supported for now (found ${PRETTY_NAME:-unknown})" ;;
esac

case "$(uname -m)" in
  x86_64) arch=amd64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) die "unsupported CPU architecture $(uname -m)" ;;
esac

for tool in curl tar sha256sum useradd systemctl; do
  command -v "$tool" >/dev/null || die "$tool is missing"
done

# A name on a private address can't get a certificate over ports 80 and 443: the certificate
# authority can't reach it. Only a DNS record can prove it.
private_name=0
if name_is_private "$domain"; then private_name=1; fi
if [[ $private_name -eq 1 && $tls == http && $with_caddy -eq 1 ]]; then
  die "$domain points at a private address, so a certificate can't be got over the web.
  Use a DNS record instead: --tls dns --dns-provider <one of: $dns_providers>"
fi
# The DNS host's token, now, so a missing one stops the install before anything changes.
dns_env=""
if [[ $tls == dns ]]; then collect_dns_env; fi

# ---------------------------------------------------------------- release

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# What's installed now, if anything. With no option choosing a version, keep it: a plain
# re-run (say, for a new setup token) mustn't move a beta or test box to stable.
installed=""
if [[ -f "$PREFIX/current/VERSION" ]]; then installed="$(cat "$PREFIX/current/VERSION")"; fi
keep=0
if [[ -n "$installed" && -z "$tarball" && -z "$pr" && $version_given -eq 0 &&
  $beta -eq 0 ]]; then
  keep=1
  say "Flytower $installed is already installed; keeping that version"
  echo "To change version, run this again with --version <x.y.z> (or latest), --beta or --pr."
fi

# The version the signed file name promises; the tarball's own VERSION must agree.
expected=""
if [[ $keep -eq 1 ]]; then
  root="$(readlink -f "$PREFIX/current")"
elif [[ -z "$tarball" ]]; then
  if [[ -n "$pr" ]]; then
    # Pull request builds live under a pr-<number> tag, which the updater never offers.
    base="https://github.com/$REPO/releases/download/pr-$pr"
    curl -fsSL -o "$work/SHA256SUMS" "$base/SHA256SUMS" ||
      die "there's no test build for pull request $pr"
    name="$(grep -o "flytower-[^ ]*-linux-$arch\.tar\.gz" "$work/SHA256SUMS" | head -n1)"
    [[ -n "$name" ]] || die "pull request $pr's build has nothing for $arch"
    say "Downloading the test build of pull request $pr ($arch)"
  else
    if [[ "$version" == latest ]]; then
      if [[ "$beta" == 1 ]]; then
        # The newest v-tagged release, betas included; test builds (pr-*) are skipped.
        version="$(curl -fsSL "https://api.github.com/repos/$REPO/releases?per_page=30" |
          sed -n 's/.*"tag_name": *"v\([^"]*\)".*/\1/p' | head -n1)"
      else
        # GitHub's latest release is the newest that isn't a pre-release (so no betas).
        version="$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" |
          sed -n 's/.*"tag_name": *"v\([^"]*\)".*/\1/p' | head -n1)"
      fi
      [[ -n "$version" ]] || die "couldn't find the latest release"
    fi
    base="https://github.com/$REPO/releases/download/v$version"
    name="flytower-$version-linux-$arch.tar.gz"
    say "Downloading Flytower $version ($arch)"
    curl -fsSL -o "$work/SHA256SUMS" "$base/SHA256SUMS"
  fi
  curl -fsSL -o "$work/$name" "$base/$name"
  command -v openssl >/dev/null || die "openssl is missing (needed to check the release's signature)"
  curl -fsSL -o "$work/SHA256SUMS.sig" "$base/SHA256SUMS.sig" ||
    die "this release isn't signed; refusing to install it"
  if [[ -n "$pr" ]]; then
    verify_sums "$PR_KEY"
  else
    verify_sums "$RELEASE_KEY"
  fi
  (cd "$work" && grep " $name\$" SHA256SUMS | sha256sum -c --quiet -) ||
    die "the download didn't match its checksum; try again"
  if [[ -n "$pr" ]]; then
    echo "Signature checked: this is a genuine Flytower test build."
  else
    echo "Release signature checked: this is a genuine Flytower release."
  fi
  tarball="$work/$name"
  expected="${name#flytower-}"
  expected="${expected%-linux-"$arch".tar.gz}"
else
  echo "Installing from $tarball as given: its signature is not checked."
fi

if [[ $keep -eq 0 ]]; then
  [[ -f "$tarball" ]] || die "no such file: $tarball"
  mkdir -p "$work/unpack"
  tar -xzf "$tarball" -C "$work/unpack"
  root="$(find "$work/unpack" -mindepth 1 -maxdepth 1 -type d | head -n1)"
fi
[[ -f "$root/VERSION" && -x "$root/bin/bun" ]] || die "${tarball:-$root} isn't a Flytower release"
version="$(cat "$root/VERSION")"
[[ -z "$expected" || "$version" == "$expected" ]] ||
  die "the download says it's $version but was published as $expected; refusing to install it"

if [[ $keep -eq 0 ]]; then
  if [[ -n "$installed" && "$(vercmp "$version" "$installed")" -lt 0 ]]; then
    say "Going back from Flytower $installed to $version"
    save_database "$installed" "$version"
  fi
  say "Installing Flytower $version"
  release="$PREFIX/releases/$version"
  rm -rf "$release.new"
  mkdir -p "$PREFIX/releases"
  cp -a "$root" "$release.new"
  rm -rf "$release"
  mv "$release.new" "$release"
  ln -sfn "$release" "$PREFIX/current.new"
  mv -T "$PREFIX/current.new" "$PREFIX/current"
fi
bun="$PREFIX/current/bin/bun"

# ---------------------------------------------------------------- users and folders

if ! getent group flytower >/dev/null; then groupadd --system flytower; fi
if ! id -u flytower >/dev/null 2>&1; then
  useradd --system --gid flytower --home-dir "$STATE_DIR" --no-create-home \
    --shell /usr/sbin/nologin flytower
fi

install -d -m 0750 -o flytower -g flytower "$STATE_DIR"
# The system helper's own folders, which the panel's user must not be able to change: its
# state (root only) and the archive of deleted servers (readable by the panel).
install -d -m 0700 -o root -g root /var/lib/flytower-agent
install -d -m 0750 -o root -g flytower /var/lib/flytower-archive
install -d -m 0755 "$CONFIG_DIR" "$CONFIG_DIR/servers" "$(dirname "$SERVERS_DIR")" "$SERVERS_DIR"
install -d -m 0755 "$PREFIX/runtimes"

# ---------------------------------------------------------------- panel config

env_file="$CONFIG_DIR/panel.env"
secret=""
if [[ -f "$env_file" ]]; then
  secret="$(sed -n 's/^NUXT_APP_SECRET=//p' "$env_file")"
fi
if [[ -z "$secret" ]]; then
  secret="$(head -c 48 /dev/urandom | base64 | tr -d '\n/+=' | head -c 64)"
fi

umask 077
cat >"$env_file.new" <<EOF
# Written by the Flytower installer. Re-running it rewrites this file but keeps the secret.
NUXT_APP_SECRET=$secret
NUXT_RP_ID=$domain
NUXT_VERSION=$version
NUXT_SERVERS_DIR=$SERVERS_DIR
HOST=127.0.0.1
PORT=$PANEL_PORT
NITRO_HOST=127.0.0.1
NITRO_PORT=$PANEL_PORT
FLYTOWER_TLS=$tls
FLYTOWER_DNS_PROVIDER=$dns_provider
FLYTOWER_TLS_WILDCARD=$wildcard
EOF
chown root:flytower "$env_file.new"
chmod 0640 "$env_file.new"
mv "$env_file.new" "$env_file"
umask 022

# ---------------------------------------------------------------- D-Bus

# The agent talks to systemd over the D-Bus system bus, as most tools do. Minimal images
# (Debian containers, say) can come without a bus daemon; systemctl gets by without one, but
# the agent can't.
if ! systemctl is-active --quiet dbus.socket && ! systemctl is-active --quiet dbus.service; then
  if ! command -v dbus-daemon >/dev/null && ! command -v dbus-broker >/dev/null; then
    say "Installing D-Bus"
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq dbus >/dev/null
  fi
  systemctl start dbus.socket 2>/dev/null || true
  systemctl start dbus.service ||
    die "couldn't start the D-Bus system bus, which the agent needs to talk to systemd"
fi

# ---------------------------------------------------------------- systemd

# Newer releases start the agent by a stable path (bin/flytower-agent), so a later release
# can swap what's behind it. Older releases only have Bun and agent.js.
if [[ -x "$PREFIX/current/bin/flytower-agent" ]]; then
  agent_exec="ExecStart=$PREFIX/current/bin/flytower-agent"
else
  agent_exec="ExecStart=$bun $PREFIX/current/agent/agent.js"
fi

cat >"$SYSTEMD_DIR/flytower-agent.service" <<EOF
# Managed by Flytower. Changes are overwritten.
[Unit]
Description=Flytower system helper
After=network-online.target
Wants=network-online.target

[Service]
$agent_exec
Environment=FLYTOWER_VERSION=$version
Environment=FLYTOWER_PANEL_GROUP=flytower
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF

cat >"$SYSTEMD_DIR/flytower-panel.service" <<EOF
# Managed by Flytower. Changes are overwritten.
[Unit]
Description=Flytower panel
After=network-online.target flytower-agent.service
Wants=network-online.target flytower-agent.service

[Service]
User=flytower
Group=flytower
UMask=0007
EnvironmentFile=$env_file
WorkingDirectory=$STATE_DIR
ExecStart=$PREFIX/current/bin/bun $PREFIX/current/panel/server/index.mjs
Restart=always
RestartSec=2
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ReadWritePaths=$STATE_DIR $SERVERS_DIR

[Install]
WantedBy=multi-user.target
EOF

cat >"$SYSTEMD_DIR/flytower-mc.slice" <<'EOF'
# Managed by Flytower. Every Minecraft server runs in this slice.
[Unit]
Description=Flytower Minecraft servers

[Slice]
MemoryAccounting=yes
CPUAccounting=yes
EOF

systemctl daemon-reload
systemctl enable --quiet flytower-agent.service flytower-panel.service
# Re-runs restart the services more often than systemd's start limit allows (five in ten
# seconds), so clear the count first rather than have a quick second run fail.
systemctl reset-failed flytower-agent.service flytower-panel.service 2>/dev/null || true
systemctl restart flytower-agent.service
systemctl restart flytower-panel.service

# ---------------------------------------------------------------- caddy

if [[ $with_caddy -eq 1 ]]; then
  if ! command -v caddy >/dev/null; then
    say "Installing Caddy"
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https gnupg >/dev/null
    curl -fsSL 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' |
      gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -fsSL 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
      >/etc/apt/sources.list.d/caddy-stable.list
    apt-get update -qq
    apt-get install -y -qq caddy >/dev/null
  fi
  if [[ $tls == dns ]]; then
    install_caddy_dns
    write_dns_env
  else
    remove_caddy_dns
  fi
  caddyfile=/etc/caddy/Caddyfile
  if [[ -f "$caddyfile" ]] && ! grep -q '^# Managed by Flytower' "$caddyfile" &&
    grep -vE '^\s*(#|$)' "$caddyfile" | grep -vqE '^\s*(:80 \{|root \* /usr/share/caddy|file_server|\})\s*$'; then
    die "$caddyfile has your own changes. Add this block to it, re-run with --no-caddy, and reload Caddy:
    $domain {
      reverse_proxy 127.0.0.1:$PANEL_PORT
    }"
  fi
  # The panel's own domain, then any server hostname whose public status page is on: Caddy
  # asks the panel before getting a certificate for a name it hasn't seen (on-demand TLS).
  # With --tls dns every certificate is got through a DNS record (acme_dns), and --wildcard
  # adds one certificate for *.<domain>.
  acme_dns=""
  [[ $tls == dns ]] && acme_dns="$(acme_dns_option "$dns_provider")"$'\n'
  wildcard_site="$(wildcard_site "$wildcard" "$PANEL_PORT")"
  [[ -z "$wildcard_site" ]] || wildcard_site+=$'\n'
  cat >"$caddyfile" <<EOF
# Managed by Flytower. Re-running the installer rewrites this file.
{
	on_demand_tls {
		ask http://127.0.0.1:$PANEL_PORT/api/public/tls-ask
	}
${acme_dns}}

$domain {
	encode zstd gzip
	reverse_proxy 127.0.0.1:$PANEL_PORT
}
${wildcard_site}
https:// {
	tls {
		on_demand
	}
	encode zstd gzip
	reverse_proxy 127.0.0.1:$PANEL_PORT
}
EOF
  # A new binary or token only takes effect on a restart, not a reload: with --tls dns, and
  # when coming back from it (the running Caddy is still the old binary, with the old token).
  if [[ $tls == dns || ${caddy_restart:-0} -eq 1 ]]; then
    systemctl restart caddy
  else
    systemctl reload-or-restart caddy
  fi
fi

# ---------------------------------------------------------------- firewall

if [[ $with_firewall -eq 1 ]]; then
  if ! command -v ufw >/dev/null; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq ufw >/dev/null
  fi
  # Keep SSH open on the port it really uses, so turning ufw on can't lock you out.
  ports="$(ssh_ports)"
  while read -r port; do
    if [[ "$port" == 22 ]]; then
      ufw allow OpenSSH >/dev/null 2>&1 || ufw allow 22/tcp comment 'ssh' >/dev/null
    else
      ufw allow "$port/tcp" comment 'ssh' >/dev/null
    fi
  done <<<"$ports"
  echo "Firewall: SSH allowed on port $(paste -sd, - <<<"$ports" | sed 's/,/, /g')." \
    "If SSH also listens on another port, run: ufw allow <port>/tcp"
  if [[ $tls == dns ]]; then
    # Nothing needs port 80 when certificates come through DNS.
    ufw delete allow 80/tcp >/dev/null 2>&1 || true
  else
    ufw allow 80/tcp comment 'flytower https redirect' >/dev/null
  fi
  if [[ $private_name -eq 1 ]]; then
    # The panel's name is private, so only local networks and VPNs need to reach it.
    ufw delete allow 443/tcp >/dev/null 2>&1 || true
    for net in $PRIVATE_NETS; do
      ufw allow from "$net" to any port 443 proto tcp comment 'flytower panel (local)' >/dev/null
    done
    echo "Firewall: $domain is a private address, so the panel is only open to local networks and VPNs."
  else
    ufw allow 443/tcp comment 'flytower panel' >/dev/null
  fi
  ufw --force enable >/dev/null
fi

# ---------------------------------------------------------------- setup token

if [[ -z "$setup_token" ]]; then
  # 20 characters from an alphabet without look-alikes.
  setup_token="$(tr -dc 'ABCDEFGHJKMNPQRSTVWXYZ23456789' </dev/urandom | head -c 20)"
fi
# The panel may still be starting from an earlier restart, and it imports and deletes this file
# as soon as it sees it. So write it under another name, set its owner and mode, then move it
# into place in one step.
token_tmp="$(mktemp "$STATE_DIR/.setup-token.XXXXXX")"
FLYTOWER_TOKEN="$setup_token" "$bun" -e \
  "await Bun.write('$token_tmp', await Bun.password.hash(process.env.FLYTOWER_TOKEN, 'argon2id'))"
chown flytower:flytower "$token_tmp"
chmod 0600 "$token_tmp"
mv -f "$token_tmp" "$STATE_DIR/setup-token.hash"
# The panel picks the token up at boot.
systemctl reset-failed flytower-panel.service 2>/dev/null || true
systemctl restart flytower-panel.service

# ---------------------------------------------------------------- done

say "Waiting for the panel"
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$PANEL_PORT/api/health" >/dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS "http://127.0.0.1:$PANEL_PORT/api/health" >/dev/null ||
  die "the panel didn't start; see: journalctl -u flytower-panel -n 50"

# A token you chose yourself may hold characters a link can't.
token_url="$(FLYTOWER_TOKEN="$setup_token" "$bun" -e 'process.stdout.write(encodeURIComponent(process.env.FLYTOWER_TOKEN))')"

cat <<EOF

  Flytower $version is installed.

  Set up      https://$domain/setup#token=$token_url
  Setup token $setup_token

  Open the link to start, or open https://$domain and type the token if the link won't open
  where you are. Either works once, within 24 hours. If you've already finished setup,
  ignore them.
  Lost it? Run this installer again for a new one; it keeps this version.

EOF
}

# Everything runs from here, so a download cut off part-way through runs nothing. Tests set
# FLYTOWER_INSTALLER_TEST=1 to load the functions without running anything.
if [[ "${FLYTOWER_INSTALLER_TEST:-}" != 1 ]]; then main "$@"; fi
