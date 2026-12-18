// Command caddy is Caddy with the DNS provider modules Flytower supports, for certificates
// through a DNS-01 check (installer --tls dns). Release builds ship it as its own signed
// download, caddy-dns-linux-<arch>.tar.gz, which only machines using DNS-01 fetch.
//
// The modules here must match the DNS helpers with a `certificates` entry in
// apps/panel/server/dns-providers.ts; a test checks.
package main

import (
	caddycmd "github.com/caddyserver/caddy/v2/cmd"

	_ "github.com/caddyserver/caddy/v2/modules/standard"

	_ "github.com/caddy-dns/acmedns"
	_ "github.com/caddy-dns/cloudflare"
	_ "github.com/caddy-dns/desec"
	_ "github.com/caddy-dns/porkbun"
	_ "github.com/caddy-dns/route53"
)

func main() {
	caddycmd.Main()
}
