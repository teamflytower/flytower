//! Keeps the Caddyfile the installer wrote up to date.
//! Since 1.2, a server's own hostname shows its public status page, which needs Caddy to get
//! certificates on demand. Only the installer wrote that, so installs from before 1.2 that
//! were updated from the panel never got it. The agent adds it when it starts.
//!
//! Machines that get certificates through DNS (installer `--tls dns`) run Flytower's own
//! build of Caddy, with DNS modules. Updates bring the build from the new release along.

use std::path::Path;

use crate::fetch::download_verified;
use crate::handlers::Context;
use crate::handlers::files::{mkdir, remove};
use crate::release::sum_for;

const MARKER: &str = "# Managed by Flytower";
const ASK: &str = "/api/public/tls-ask";

/// The Caddyfile for a panel on `domain`, with every other name a server hostname whose page
/// Caddy checks with the panel first. Must match what `installer/install.sh` writes with
/// `--tls http`. Caddyfiles written with `--tls dns` already have the `ask`, so this never
/// replaces them.
#[must_use]
pub fn caddyfile(domain: &str, port: u16) -> String {
    format!(
        "# Managed by Flytower. Re-running the installer rewrites this file.
{{
\ton_demand_tls {{
\t\task http://127.0.0.1:{port}{ASK}
\t}}
}}

{domain} {{
\tencode zstd gzip
\treverse_proxy 127.0.0.1:{port}
}}

https:// {{
\ttls {{
\t\ton_demand
\t}}
\tencode zstd gzip
\treverse_proxy 127.0.0.1:{port}
}}
"
    )
}

/// The panel's domain and port, from the `panel.env` the installer wrote.
#[must_use]
pub fn panel_address(env: &str) -> Option<(String, u16)> {
    let value = |key: &str| {
        env.lines()
            .find_map(|l| l.strip_prefix(key).map(|v| v.trim().to_string()))
    };
    let domain = value("NUXT_RP_ID=")?;
    let valid = !domain.is_empty()
        && domain
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-');
    if !valid {
        return None;
    }
    let port = value("PORT=").and_then(|p| p.parse().ok()).unwrap_or(3000);
    Some((domain, port))
}

fn run(ctx: &Context, file: &str, args: &[&str]) -> Result<(), String> {
    let r = ctx.exec.run(file, args);
    if r.code == 0 {
        return Ok(());
    }
    let why = r.stderr.trim();
    Err(format!(
        "{file} {}: {}",
        args.first().copied().unwrap_or_default(),
        if why.is_empty() { "failed" } else { why }
    ))
}

/// Rewrites a Caddyfile the installer wrote that can't serve server hostnames yet, and
/// reloads Caddy. A Caddyfile without the installer's marker is the person's own and is left
/// alone. The old file is kept beside it as `Caddyfile.before-hostnames`.
///
/// # Errors
/// If Caddy rejects the new file (the old one stays), a file can't be written, or Caddy
/// won't reload.
pub fn refresh_caddyfile(ctx: &Context) -> Result<bool, String> {
    let path = Path::new(&ctx.paths.caddyfile);
    let Ok(current) = std::fs::read_to_string(path) else {
        return Ok(false);
    };
    if !current.starts_with(MARKER) || current.contains(ASK) {
        return Ok(false);
    }
    let env =
        std::fs::read_to_string(Path::new(&ctx.paths.config).join("panel.env")).unwrap_or_default();
    let Some((domain, port)) = panel_address(&env) else {
        return Ok(false);
    };

    let display = path.display();
    let next = format!("{display}.new");
    std::fs::write(&next, caddyfile(&domain, port)).map_err(|e| format!("writing {next}: {e}"))?;
    if let Err(e) = run(
        ctx,
        "caddy",
        &["validate", "--config", &next, "--adapter", "caddyfile"],
    ) {
        let _ = std::fs::remove_file(&next);
        return Err(e);
    }
    std::fs::copy(path, format!("{display}.before-hostnames"))
        .map_err(|e| format!("keeping the old Caddyfile: {e}"))?;
    std::fs::rename(&next, path).map_err(|e| format!("replacing {display}: {e}"))?;
    run(ctx, "systemctl", &["reload-or-restart", "caddy"])?;
    Ok(true)
}

/// Where the installer and updater record which Caddy download is in place (its SHA-256), so
/// an update only fetches Caddy when it changed.
pub const CADDY_DNS_SUM: &str = "caddy-dns.sha256";

/// The DNS host Caddy uses, if the installer chose `--tls dns`, from `panel.env`.
#[must_use]
pub fn dns_provider(env: &str) -> Option<String> {
    let value = |key: &str| env.lines().find_map(|l| l.strip_prefix(key).map(str::trim));
    if value("FLYTOWER_TLS=")? != "dns" {
        return None;
    }
    value("FLYTOWER_DNS_PROVIDER=")
        .filter(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric()))
        .map(str::to_string)
}

/// Release archives name the CPU as Go does.
fn caddy_asset(arch: &str) -> String {
    let arch = if arch == "aarch64" { "arm64" } else { "amd64" };
    format!("caddy-dns-linux-{arch}.tar.gz")
}

/// On a machine using `--tls dns`, puts the Caddy build from the release at `base` (whose
/// `sums` are already checked against its signature) in place and restarts Caddy. Does
/// nothing on other machines, or when that build is the one already in place. Returns whether
/// Caddy was replaced.
///
/// # Errors
/// If the release has no build for this machine, the download doesn't match, the new Caddy
/// can't use the DNS host, or it can't be put in place. The old Caddy keeps running.
pub fn refresh_caddy_binary(
    ctx: &Context,
    base: &str,
    sums: &str,
    work: &Path,
) -> Result<bool, String> {
    let env =
        std::fs::read_to_string(Path::new(&ctx.paths.config).join("panel.env")).unwrap_or_default();
    let Some(provider) = dns_provider(&env) else {
        return Ok(false);
    };
    let asset = caddy_asset(&ctx.arch);
    let sha = sum_for(sums, &asset)
        .ok_or_else(|| format!("the release has no {asset}, so Caddy wasn't updated"))?;
    let record = Path::new(&ctx.paths.state).join(CADDY_DNS_SUM);
    if std::fs::read_to_string(&record).is_ok_and(|s| s.trim() == sha) {
        return Ok(false);
    }
    let archive = work.join(&asset);
    download_verified(
        ctx.fetch.as_ref(),
        &format!("{base}/{asset}"),
        &archive,
        sha,
    )
    .map_err(|e| e.message)?;
    let unpack = work.join("caddy-dns");
    mkdir(&unpack, 0o755).map_err(|e| e.message)?;
    let (a, u) = (archive.to_string_lossy(), unpack.to_string_lossy());
    let tar = ctx
        .exec
        .run("tar", &["-xzf", &a, "-C", &u, "--no-same-owner", "caddy"]);
    if tar.code != 0 {
        return Err(format!("unpacking Caddy failed: {}", tar.stderr.trim()));
    }
    let new = unpack.join("caddy");
    let new_str = new.to_string_lossy();
    let modules = ctx.exec.run(&new_str, &["list-modules"]);
    let module = format!("dns.providers.{provider}");
    if modules.code != 0 || !modules.stdout.lines().any(|l| l.trim() == module) {
        return Err(format!(
            "the new Caddy can't use {provider}, so it wasn't put in place"
        ));
    }
    let bin = Path::new(&ctx.paths.caddy_bin);
    let next = format!("{}.new", bin.display());
    std::fs::copy(&new, &next).map_err(|e| format!("copying Caddy: {e}"))?;
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&next, std::fs::Permissions::from_mode(0o755))
            .map_err(|e| format!("copying Caddy: {e}"))?;
    }
    std::fs::rename(&next, bin).map_err(|e| format!("replacing {}: {e}", bin.display()))?;
    let _ = remove(&unpack);
    // A new binary only runs after a restart.
    run(ctx, "systemctl", &["restart", "caddy"])?;
    let _ = std::fs::write(&record, format!("{sha}\n"));
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::exec::ExecResult;
    use crate::handlers::testing::{Fake, TempRoot};

    const OLD: &str = "# Managed by Flytower. Re-running the installer rewrites this file.
panel.example.com {
\tencode zstd gzip
\treverse_proxy 127.0.0.1:3000
}
";
    const ENV: &str = "NUXT_APP_SECRET=x\nNUXT_RP_ID=panel.example.com\nPORT=3000\n";

    fn machine(file: Option<&str>, env: &str, fake: &Fake) -> (TempRoot, Context) {
        let root = TempRoot::new("caddy");
        std::fs::create_dir_all(&root.paths.config).unwrap();
        std::fs::write(Path::new(&root.paths.config).join("panel.env"), env).unwrap();
        if let Some(f) = file {
            std::fs::write(&root.paths.caddyfile, f).unwrap();
        }
        let ctx = fake.context(&root.paths);
        (root, ctx)
    }

    fn read(path: &str) -> String {
        std::fs::read_to_string(path).unwrap()
    }

    #[test]
    fn adds_server_hostnames_to_an_old_caddyfile_keeps_it_and_reloads() {
        let fake = Fake::default();
        let (root, ctx) = machine(Some(OLD), ENV, &fake);
        assert!(refresh_caddyfile(&ctx).unwrap());
        let path = &root.paths.caddyfile;
        assert_eq!(read(path), caddyfile("panel.example.com", 3000));
        assert_eq!(read(&format!("{path}.before-hostnames")), OLD);
        assert!(!Path::new(&format!("{path}.new")).exists());
        assert_eq!(
            fake.ran(),
            vec![
                format!("caddy validate --config {path}.new --adapter caddyfile"),
                "systemctl reload-or-restart caddy".to_string(),
            ]
        );
    }

    #[test]
    fn uses_the_port_in_panel_env() {
        let fake = Fake::default();
        let (root, ctx) = machine(
            Some(OLD),
            "NUXT_RP_ID=panel.example.com\nPORT=3100\n",
            &fake,
        );
        refresh_caddyfile(&ctx).unwrap();
        assert!(
            read(&root.paths.caddyfile).contains("ask http://127.0.0.1:3100/api/public/tls-ask")
        );
    }

    #[test]
    fn leaves_current_and_hand_written_caddyfiles_alone() {
        let current = caddyfile("panel.example.com", 3000);
        let own = "panel.example.com {\n\treverse_proxy 127.0.0.1:3000\n}\n";
        for file in [current.as_str(), own] {
            let fake = Fake::default();
            let (root, ctx) = machine(Some(file), ENV, &fake);
            assert!(!refresh_caddyfile(&ctx).unwrap());
            assert_eq!(read(&root.paths.caddyfile), file);
            assert!(fake.ran().is_empty());
        }
    }

    #[test]
    fn does_nothing_without_caddy_or_a_domain() {
        let fake = Fake::default();
        assert!(!refresh_caddyfile(&machine(None, ENV, &fake).1).unwrap());
        assert!(!refresh_caddyfile(&machine(Some(OLD), "PORT=3000\n", &fake).1).unwrap());
        assert!(fake.ran().is_empty());
    }

    #[test]
    fn keeps_the_old_file_when_caddy_rejects_the_new_one() {
        let fake = Fake::new(vec![(
            "caddy validate",
            ExecResult {
                code: 1,
                stdout: String::new(),
                stderr: "bad config".into(),
            },
        )]);
        let (root, ctx) = machine(Some(OLD), ENV, &fake);
        assert_eq!(
            refresh_caddyfile(&ctx).unwrap_err(),
            "caddy validate: bad config"
        );
        assert_eq!(read(&root.paths.caddyfile), OLD);
        assert!(!Path::new(&format!("{}.new", root.paths.caddyfile)).exists());
        assert!(!fake.ran().iter().any(|c| c.starts_with("systemctl")));
    }

    #[test]
    fn is_what_the_installer_writes() {
        let script = std::fs::read_to_string(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../installer/install.sh"),
        )
        .unwrap();
        let start = "cat >\"$caddyfile\" <<EOF\n";
        let body = &script[script.find(start).unwrap() + start.len()..];
        let heredoc = &body[..=body.find("\nEOF\n").unwrap()];
        // As written with --tls http: no acme_dns option and no wildcard site.
        let written = heredoc
            .replace("${acme_dns}", "")
            .replace("${wildcard_site}", "")
            .replace("$domain", "panel.example.com")
            .replace("$PANEL_PORT", "3000");
        assert_eq!(caddyfile("panel.example.com", 3000), written);
    }

    #[test]
    fn reads_the_dns_host_only_with_tls_dns() {
        let dns = "FLYTOWER_TLS=dns\nFLYTOWER_DNS_PROVIDER=cloudflare\n";
        assert_eq!(dns_provider(dns), Some("cloudflare".into()));
        assert_eq!(
            dns_provider("FLYTOWER_TLS=http\nFLYTOWER_DNS_PROVIDER=\n"),
            None
        );
        assert_eq!(dns_provider(ENV), None);
        assert_eq!(
            dns_provider("FLYTOWER_TLS=dns\nFLYTOWER_DNS_PROVIDER=a b\n"),
            None
        );
        assert_eq!(caddy_asset("aarch64"), "caddy-dns-linux-arm64.tar.gz");
        assert_eq!(caddy_asset("x86_64"), "caddy-dns-linux-amd64.tar.gz");
    }

    #[test]
    fn leaves_caddy_alone_without_tls_dns() {
        let fake = Fake::default();
        let (root, ctx) = machine(None, ENV, &fake);
        let work = Path::new(&root.paths.state).join("work");
        assert!(!refresh_caddy_binary(&ctx, "https://x", "", &work).unwrap());
        assert!(fake.ran().is_empty());
    }

    #[test]
    fn skips_the_download_when_that_caddy_is_in_place() {
        let fake = Fake::default();
        let env = "FLYTOWER_TLS=dns\nFLYTOWER_DNS_PROVIDER=desec\n";
        let (root, ctx) = machine(None, env, &fake);
        let sha = "a".repeat(64);
        std::fs::create_dir_all(&root.paths.state).unwrap();
        std::fs::write(Path::new(&root.paths.state).join(CADDY_DNS_SUM), &sha).unwrap();
        let sums = format!("{sha}  {}\n", caddy_asset(&ctx.arch));
        let work = Path::new(&root.paths.state).join("work");
        assert!(!refresh_caddy_binary(&ctx, "https://x", &sums, &work).unwrap());
        assert!(fake.ran().is_empty());
        assert_eq!(
            refresh_caddy_binary(&ctx, "https://x", "", &work).unwrap_err(),
            format!(
                "the release has no {}, so Caddy wasn't updated",
                caddy_asset(&ctx.arch)
            )
        );
    }

    #[test]
    fn reads_the_domain_and_port() {
        assert_eq!(panel_address(ENV), Some(("panel.example.com".into(), 3000)));
        assert_eq!(
            panel_address("NUXT_RP_ID=a.example\n"),
            Some(("a.example".into(), 3000))
        );
        assert_eq!(panel_address("NUXT_RP_ID=bad name\n"), None);
    }
}
