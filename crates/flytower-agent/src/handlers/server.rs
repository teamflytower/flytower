//! Creating, changing and removing the OS side of a server.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde_json::{Value, json};

use super::Context;
use super::files::{mkdir, read, remove as rm, write};
use super::runtime;
use super::service::unit_name;
use crate::envelope::{AgentError, ErrorCode};
use crate::folders::archive_dir;
use crate::units::{
    env_file, hidden_paths, is_launch, limits_drop_in, probe_flag, probe_jar, template_unit,
};

/// The Linux user that owns and runs a server.
#[must_use]
pub fn user_name(server: &str) -> String {
    format!("mc-{server}")
}

/// ufw rules are tagged so delete can find exactly the rule create added.
#[must_use]
pub fn ufw_comment(server: &str) -> String {
    format!("flytower server {server}")
}

pub(crate) fn run(ctx: &Context, file: &str, args: &[&str]) -> Result<String, AgentError> {
    let r = ctx.exec.run(file, args);
    if r.code != 0 {
        let stderr = r.stderr.trim();
        let why = if stderr.is_empty() { "failed" } else { stderr };
        let first = args.first().copied().unwrap_or("");
        return Err(AgentError::new(
            ErrorCode::Failed,
            format!("{file} {first}: {why}"),
        ));
    }
    Ok(r.stdout)
}

fn user_exists(ctx: &Context, user: &str) -> bool {
    ctx.exec.run("id", &["-u", user]).code == 0
}

struct Files {
    dir: PathBuf,
    env: PathBuf,
    drop_in_dir: PathBuf,
    template: PathBuf,
}

fn files(ctx: &Context, name: &str) -> Files {
    let systemd = Path::new(&ctx.paths.systemd);
    Files {
        dir: Path::new(&ctx.paths.servers).join(name),
        env: Path::new(&ctx.paths.config)
            .join("servers")
            .join(format!("{name}.env")),
        drop_in_dir: systemd.join(format!("{}.d", unit_name(name))),
        template: systemd.join("flytower-mc@.service"),
    }
}

fn str(p: &Path) -> &str {
    p.to_str().unwrap_or_default()
}

fn java_home(ctx: &Context, major: i64) -> Result<PathBuf, AgentError> {
    super::runtime::current(ctx, major)
        .map(|b| b.home)
        .ok_or_else(|| {
            AgentError::new(
                ErrorCode::Failed,
                format!("Java {major} is not installed; run runtime.install first"),
            )
        })
}

/// Brings the systemd template up to date when the agent starts, so servers made by an older
/// version pick up changes. Only if a server exists (the template does) and it differs.
/// `daemon-reload` doesn't restart running servers.
///
/// # Errors
/// If the template can't be written or systemd can't reload.
pub fn refresh_template(ctx: &Context) -> Result<bool, AgentError> {
    let file = Path::new(&ctx.paths.systemd).join("flytower-mc@.service");
    let wanted = template_unit(&ctx.paths, &ctx.panel_group);
    match read(&file) {
        None => Ok(false),
        Some(current) if current == wanted => Ok(false),
        Some(_) => {
            write(&file, &wanted, 0o644)?;
            run(ctx, "systemctl", &["daemon-reload"])?;
            Ok(true)
        }
    }
}

/// `server.create`: its user, its folder (owned by the server, group = the panel, setgid so
/// files stay manageable), its environment file, memory limits and a firewall rule. It doesn't
/// download Minecraft; the panel writes the jar into the folder.
///
/// # Errors
/// `conflict` if it exists, `failed` if Java is missing or a step fails.
pub fn create(
    name: &str,
    port: i64,
    memory_mb: i64,
    java_major: i64,
    ctx: &Context,
) -> Result<Value, AgentError> {
    let user = user_name(name);
    let f = files(ctx, name);
    if f.dir.exists() || user_exists(ctx, &user) {
        return Err(AgentError::new(
            ErrorCode::Conflict,
            format!("a server called {name} already exists"),
        ));
    }
    let java = java_home(ctx, java_major)?;
    let dir = str(&f.dir);
    run(
        ctx,
        "useradd",
        &[
            "--system",
            "--home-dir",
            dir,
            "--no-create-home",
            "--shell",
            "/usr/sbin/nologin",
            "--user-group",
            &user,
        ],
    )?;
    mkdir(&f.dir, 0o777)?;
    run(ctx, "chown", &[&format!("{user}:{}", ctx.panel_group), dir])?;
    run(ctx, "chmod", &["2770", dir])?;

    mkdir(&Path::new(&ctx.paths.config).join("servers"), 0o755)?;
    {
        // Resolved again under the major's lock, so an update can't remove the build between
        // choosing it and naming it in the env file (which keeps it from being removed).
        let lock = runtime::lock_for(java_major);
        let _held = runtime::hold(&lock);
        let java = java_home(ctx, java_major).unwrap_or(java);
        write(&f.env, &env_file(str(&java), memory_mb, None, None), 0o644)?;
    }
    mkdir(&f.drop_in_dir, 0o755)?;
    write(
        &f.template,
        &template_unit(&ctx.paths, &ctx.panel_group),
        0o644,
    )?;
    write(
        &f.drop_in_dir.join("limits.conf"),
        &limits_drop_in(memory_mb),
        0o644,
    )?;
    let unit = unit_name(name);
    run(ctx, "systemctl", &["daemon-reload"])?;
    run(ctx, "systemctl", &["enable", &unit])?;
    run(
        ctx,
        "ufw",
        &[
            "allow",
            &format!("{port}/tcp"),
            "comment",
            &ufw_comment(name),
        ],
    )?;

    Ok(json!({ "directory": dir, "user": user, "unit": unit }))
}

fn env_value<'a>(env: &'a str, key: &str) -> Option<&'a str> {
    env.lines()
        .find_map(|l| l.strip_prefix(key)?.strip_prefix('='))
}

fn swap_firewall_rule(name: &str, port: i64, ctx: &Context) -> Result<(), AgentError> {
    let status = ctx.exec.run("ufw", &["status", "numbered"]);
    for n in ufw_rule_numbers(&status.stdout, name) {
        run(ctx, "ufw", &["--force", "delete", &n.to_string()])?;
    }
    run(
        ctx,
        "ufw",
        &[
            "allow",
            &format!("{port}/tcp"),
            "comment",
            &ufw_comment(name),
        ],
    )?;
    Ok(())
}

/// `server.expose`: opens the server's own port in the firewall, or closes it when players
/// reach the server through the hostname router instead.
///
/// # Errors
/// `not_found` for an unknown server, `failed` if ufw fails.
pub fn expose(name: &str, port: i64, public: bool, ctx: &Context) -> Result<Value, AgentError> {
    if !files(ctx, name).env.exists() {
        return Err(AgentError::new(
            ErrorCode::NotFound,
            format!("no server called {name}"),
        ));
    }
    if public {
        swap_firewall_rule(name, port, ctx)?;
    } else {
        let status = ctx.exec.run("ufw", &["status", "numbered"]);
        for n in ufw_rule_numbers(&status.stdout, name) {
            run(ctx, "ufw", &["--force", "delete", &n.to_string()])?;
        }
    }
    Ok(json!({}))
}

/// `server.configure`: memory, Java and the start line rewrite the env file (memory also the
/// `MemoryMax` drop-in); port swaps the firewall rule. All take effect on the next restart.
///
/// # Errors
/// `not_found` for an unknown server, `failed` if Java is missing or a step fails.
pub fn configure(
    name: &str,
    memory_mb: Option<i64>,
    port: Option<i64>,
    java_major: Option<i64>,
    launch: Option<&str>,
    probe: Option<bool>,
    ctx: &Context,
) -> Result<Value, AgentError> {
    let f = files(ctx, name);
    if !f.env.exists() {
        return Err(AgentError::new(
            ErrorCode::NotFound,
            format!("no server called {name}"),
        ));
    }
    if memory_mb.is_some() || java_major.is_some() || launch.is_some() || probe.is_some() {
        // The lock of the major being written (or, keeping Java, the one the file names now)
        // is held from reading the file to writing it, so an update rewriting it and removing
        // the old build in between can't be undone by writing the old path back.
        let major = java_major.or_else(|| {
            let env = read(&f.env).unwrap_or_default();
            env_value(&env, "JAVA_HOME").and_then(|j| runtime::major_of_home(ctx, j))
        });
        let lock = major.map(runtime::lock_for);
        let _held = lock.as_deref().map(runtime::hold);
        let env = read(&f.env).unwrap_or_default();
        let java = match java_major {
            Some(major) => Some(str(&java_home(ctx, major)?).to_string()),
            // An empty `JAVA_HOME=` counts as none.
            None => env_value(&env, "JAVA_HOME")
                .filter(|v| !v.is_empty())
                .map(str::to_string),
        };
        let heap = memory_mb.or_else(|| {
            env_value(&env, "HEAP_MB")
                .filter(|v| !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit()))
                .and_then(|v| v.parse().ok())
        });
        let env_path = f.env.display();
        let java = java.ok_or_else(|| {
            AgentError::new(ErrorCode::Failed, format!("{env_path} has no JAVA_HOME"))
        })?;
        let heap = heap.filter(|h| *h != 0).ok_or_else(|| {
            AgentError::new(ErrorCode::Failed, format!("{env_path} has no HEAP_MB"))
        })?;
        // Kept as it was unless this call changes it.
        let launch = launch.or_else(|| env_value(&env, "LAUNCH").filter(|l| is_launch(l)));
        // The probe stays as it was unless this call says; its flag is always rebuilt from the
        // agent's own paths. A release without the jar leaves it off rather than stop the server
        // starting.
        let probe =
            probe.unwrap_or_else(|| env_value(&env, "PROBE").is_some_and(|p| !p.is_empty()));
        let flag = (probe && probe_jar(&ctx.paths).is_file()).then(|| probe_flag(&ctx.paths, name));
        write(
            &f.env,
            &env_file(&java, heap, launch, flag.as_deref()),
            0o644,
        )?;
        if let Some(memory_mb) = memory_mb {
            mkdir(&f.drop_in_dir, 0o755)?;
            write(
                &f.drop_in_dir.join("limits.conf"),
                &limits_drop_in(memory_mb),
                0o644,
            )?;
            run(ctx, "systemctl", &["daemon-reload"])?;
        }
    }
    if let Some(port) = port {
        swap_firewall_rule(name, port, ctx)?;
    }
    Ok(json!({}))
}

/// Where `server.install` runs a loader's installer, inside the panel's staging folder.
pub const INSTALL_DIR: &str = ".flytower-staging/install";
/// The installer the panel downloaded and checked into [`INSTALL_DIR`].
pub const INSTALLER_JAR: &str = "installer.jar";
/// An installer downloads the game's libraries (about 140 MB for one loader), so give it time.
const INSTALL_SECS: u64 = 15 * 60;
/// How much of the installer's output goes back to the panel.
const OUTPUT_CHARS: usize = 4000;

fn tail(text: &str, chars: usize) -> String {
    let count = text.chars().count();
    text.chars().skip(count.saturating_sub(chars)).collect()
}

/// `server.install`: runs `java -jar installer.jar <args>` once in the server's install folder,
/// as the server's own user with the server's Java, sandboxed like the server's unit with only
/// that folder writable. The installer downloads from the loader's own site and Mojang, so
/// the network stays on. It never runs as root or as the panel.
///
/// # Errors
/// `not_found` for an unknown server, `failed` if the folder or installer is missing or the
/// installer fails.
pub fn install(
    name: &str,
    args: &[String],
    java_major: Option<i64>,
    ctx: &Context,
) -> Result<Value, AgentError> {
    let f = files(ctx, name);
    let Some(env) = read(&f.env) else {
        return Err(AgentError::new(
            ErrorCode::NotFound,
            format!("no server called {name}"),
        ));
    };
    let java = match java_major {
        Some(major) => str(&java_home(ctx, major)?).to_string(),
        None => env_value(&env, "JAVA_HOME")
            .filter(|j| !j.is_empty())
            .ok_or_else(|| AgentError::new(ErrorCode::Failed, "the server has no JAVA_HOME"))?
            .to_string(),
    };
    let folder = f.dir.join(INSTALL_DIR);
    // Not followed through a link: the folder must be the one the panel made.
    let real_dir = std::fs::symlink_metadata(&folder).is_ok_and(|m| m.is_dir());
    let real_jar = std::fs::symlink_metadata(folder.join(INSTALLER_JAR)).is_ok_and(|m| m.is_file());
    if !real_dir || !real_jar {
        return Err(AgentError::new(
            ErrorCode::Failed,
            format!("{INSTALL_DIR}/{INSTALLER_JAR} isn't there"),
        ));
    }
    let user = user_name(name);
    let folder = str(&folder).to_string();
    let hidden = hidden_paths(&ctx.paths)
        .iter()
        .map(|p| format!("-{p}"))
        .collect::<Vec<_>>()
        .join(" ");
    let mut command: Vec<String> = vec![
        "--wait".into(),
        "--pipe".into(),
        "--collect".into(),
        "--quiet".into(),
        "--service-type=exec".into(),
        format!("--unit=flytower-install-{name}"),
        format!("--uid={user}"),
        format!("--gid={user}"),
        format!("--working-directory={folder}"),
        format!("--setenv=HOME={folder}"),
    ];
    for property in [
        format!("SupplementaryGroups={}", ctx.panel_group),
        "UMask=0007".into(),
        "NoNewPrivileges=yes".into(),
        "ProtectSystem=strict".into(),
        "ProtectHome=yes".into(),
        "PrivateTmp=yes".into(),
        "PrivateDevices=yes".into(),
        format!("ReadWritePaths={folder}"),
        format!("InaccessiblePaths={hidden}"),
        format!("RuntimeMaxSec={INSTALL_SECS}"),
        "Slice=flytower-mc.slice".into(),
    ] {
        command.push("-p".into());
        command.push(property);
    }
    command.push("--".into());
    command.push(format!("{java}/bin/java"));
    command.push("-jar".into());
    command.push(INSTALLER_JAR.into());
    command.extend(args.iter().cloned());
    let command: Vec<&str> = command.iter().map(String::as_str).collect();
    let r = ctx.exec.run_for(
        "systemd-run",
        &command,
        Duration::from_secs(INSTALL_SECS + 60),
    );
    let output = tail(&format!("{}{}", r.stdout, r.stderr), OUTPUT_CHARS);
    if r.code != 0 {
        let last = output
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("");
        return Err(AgentError::new(
            ErrorCode::Failed,
            format!("the installer failed (exit {}): {}", r.code, last.trim()),
        ));
    }
    Ok(json!({ "output": output }))
}

/// `server.permissions`: restores group access across a server folder (the owner stays the
/// server's user). Symlinks aren't followed. Every folder also gets setgid, so files the server
/// writes later (new region files, say) belong to the panel's group too: without it, a folder
/// copied in from elsewhere gives them the server's own group, which the panel can't read.
///
/// # Errors
/// `not_found` for an unknown server, `failed` if chgrp or chmod fail.
pub fn permissions(name: &str, ctx: &Context) -> Result<Value, AgentError> {
    let f = files(ctx, name);
    if !f.dir.exists() {
        return Err(AgentError::new(
            ErrorCode::NotFound,
            format!("no server called {name}"),
        ));
    }
    let dir = str(&f.dir);
    run(
        ctx,
        "chgrp",
        &["-R", "--no-dereference", &ctx.panel_group, dir],
    )?;
    run(ctx, "chmod", &["-R", "g+rwX,o-rwx", dir])?;
    crate::safe_fs::setgid_dirs(&f.dir).map_err(|e| {
        AgentError::new(
            ErrorCode::Failed,
            format!("can't set setgid on the folders in {dir}: {e}"),
        )
    })?;
    Ok(json!({}))
}

/// Rule numbers tagged for this server, highest first so deleting one doesn't renumber the
/// rest. Lines look like `[ 2] 25565/tcp  ALLOW IN  Anywhere  # flytower server survival`.
#[must_use]
pub fn ufw_rule_numbers(status_numbered: &str, name: &str) -> Vec<u32> {
    ufw_rules_tagged(status_numbered, &ufw_comment(name))
}

/// Rule numbers whose comment is exactly `wanted`, highest first.
#[must_use]
pub fn ufw_rules_tagged(status_numbered: &str, wanted: &str) -> Vec<u32> {
    let mut numbers: Vec<u32> = status_numbered
        .lines()
        .filter_map(|line| {
            let rest = line.strip_prefix('[')?;
            let (number, rest) = rest.split_once(']')?;
            let (_, comment) = rest.rsplit_once("# ")?;
            (comment.trim() == wanted)
                .then(|| number.trim().parse().ok())
                .flatten()
        })
        .collect();
    numbers.sort_unstable_by(|a, b| b.cmp(a));
    numbers
}

/// `server.delete`. The folder is archived to a tarball first, so a mistaken delete can be
/// undone by hand; the panel prunes old archives.
///
/// # Errors
/// `not_found` for an unknown server, `failed` if a step fails.
pub fn remove(name: &str, ctx: &Context) -> Result<Value, AgentError> {
    let user = user_name(name);
    let f = files(ctx, name);
    if !f.dir.exists() && !user_exists(ctx, &user) {
        return Err(AgentError::new(
            ErrorCode::NotFound,
            format!("no server called {name}"),
        ));
    }
    ctx.exec
        .run("systemctl", &["disable", "--now", &unit_name(name)]);

    let archived_to = if f.dir.exists() {
        // Readable by the panel's group, so a deleted server can be imported again. Only root
        // can change the folder, so the tarball's path can't be swapped for a link.
        let archive = archive_dir(ctx)?;
        let stamp = crate::time::iso(SystemTime::now()).replace([':', '.'], "-");
        let tarball = archive.join(format!("{name}-{stamp}.tar.gz"));
        let to = str(&tarball);
        run(ctx, "tar", &["-czf", to, "-C", &ctx.paths.servers, name])?;
        run(ctx, "chgrp", &[&ctx.panel_group, to])?;
        run(ctx, "chmod", &["0640", to])?;
        rm(&f.dir)?;
        Some(to.to_string())
    } else {
        None
    };

    let status = ctx.exec.run("ufw", &["status", "numbered"]);
    for n in ufw_rule_numbers(&status.stdout, name) {
        run(ctx, "ufw", &["--force", "delete", &n.to_string()])?;
    }
    rm(&f.env)?;
    rm(&f.drop_in_dir)?;
    if user_exists(ctx, &user) {
        run(ctx, "userdel", &[&user])?;
    }
    run(ctx, "systemctl", &["daemon-reload"])?;
    Ok(json!({ "archivedTo": archived_to }))
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::handlers::testing::{Fake, TempRoot, out};

    struct Setup {
        root: TempRoot,
        fake: Fake,
    }

    impl Setup {
        fn new(answers: Vec<(&str, crate::exec::ExecResult)>) -> Self {
            let root = TempRoot::new("server");
            crate::handlers::testing::fake_java(&root.paths.runtimes, "temurin-25", "25.0.1+8");
            Self {
                fake: Fake::new(answers),
                root,
            }
        }
        fn ctx(&self) -> Context {
            self.fake.context(&self.root.paths)
        }
        fn path(&self, p: &str) -> PathBuf {
            Path::new(&self.root.paths.servers)
                .parent()
                .unwrap()
                .join(p)
        }
    }

    fn absent() -> crate::exec::ExecResult {
        crate::exec::ExecResult {
            code: 1,
            ..Default::default()
        }
    }

    #[test]
    fn creates_user_folder_env_limits_unit_and_firewall_rule() {
        let s = Setup::new(vec![("id -u mc-survival", absent())]);
        let r = create("survival", 25565, 6144, 25, &s.ctx()).unwrap();
        assert_eq!(r["user"], "mc-survival");
        assert!(crate::verbs::check_result("server.create", &r).is_ok());
        let dir = s.path("servers/survival");
        let cmds = s.fake.ran();
        assert!(cmds.contains(&format!("useradd --system --home-dir {} --no-create-home --shell /usr/sbin/nologin --user-group mc-survival", dir.display())));
        assert!(cmds.contains(&format!("chown mc-survival:flytower {}", dir.display())));
        assert!(cmds.contains(&format!("chmod 2770 {}", dir.display())));
        assert!(cmds.contains(&"ufw allow 25565/tcp comment flytower server survival".to_string()));
        let at = |c: &str| cmds.iter().position(|x| x == c).unwrap();
        assert!(
            at("systemctl daemon-reload") < at("systemctl enable flytower-mc@survival.service")
        );

        let env = fs::read_to_string(s.path("etc/servers/survival.env")).unwrap();
        assert!(env.contains(&format!("JAVA_HOME={}/temurin-25", s.root.paths.runtimes)));
        assert!(env.contains("HEAP_MB=6144"));
        let limits =
            fs::read_to_string(s.path("systemd/flytower-mc@survival.service.d/limits.conf"))
                .unwrap();
        assert!(limits.contains("MemoryMax=7168M"));
        let unit = fs::read_to_string(s.path("systemd/flytower-mc@.service")).unwrap();
        assert!(unit.contains("User=mc-%i") && unit.contains("ProtectSystem=strict"));
    }

    #[test]
    fn refuses_to_create_twice_or_without_java() {
        let s = Setup::new(vec![]);
        assert_eq!(
            create("survival", 25565, 6144, 25, &s.ctx())
                .unwrap_err()
                .code,
            ErrorCode::Conflict
        );
        assert!(!s.fake.ran().iter().any(|c| c.starts_with("useradd")));

        let s = Setup::new(vec![("id -u", absent())]);
        let err = create("survival", 25565, 6144, 21, &s.ctx()).unwrap_err();
        assert!(err.message.contains("Java 21"), "{}", err.message);
    }

    #[test]
    fn exposes_and_hides_a_server() {
        let status = "[ 1] 25566/tcp  ALLOW IN    Anywhere    # flytower server survival\n\
                      [ 2] 25565/tcp  ALLOW IN    Anywhere    # flytower router\n";
        let s = Setup::new(vec![("ufw status numbered", out(status))]);
        assert_eq!(
            expose("survival", 25566, false, &s.ctx()).unwrap_err().code,
            ErrorCode::NotFound
        );
        fs::create_dir_all(s.path("etc/servers")).unwrap();
        fs::write(s.path("etc/servers/survival.env"), "HEAP_MB=1024\n").unwrap();

        expose("survival", 25566, false, &s.ctx()).unwrap();
        let cmds = s.fake.ran();
        assert!(
            cmds.contains(&"ufw --force delete 1".to_string()),
            "{cmds:?}"
        );
        assert!(!cmds.iter().any(|c| c.starts_with("ufw allow")), "{cmds:?}");
        assert!(
            !cmds.contains(&"ufw --force delete 2".to_string()),
            "touched the router's rule"
        );

        s.fake.clear();
        expose("survival", 25566, true, &s.ctx()).unwrap();
        assert!(
            s.fake
                .ran()
                .contains(&"ufw allow 25566/tcp comment flytower server survival".to_string())
        );
    }

    #[test]
    fn deletes_archiving_first() {
        let status = "[ 1] 22/tcp     ALLOW IN    Anywhere\n\
                      [ 2] 25565/tcp  ALLOW IN    Anywhere    # flytower server survival\n\
                      [ 3] 25565/tcp (v6) ALLOW IN Anywhere (v6) # flytower server survival\n";
        let s = Setup::new(vec![("ufw status numbered", out(status))]);
        fs::create_dir_all(s.path("servers/survival")).unwrap();
        let r = remove("survival", &s.ctx()).unwrap();
        assert!(
            r["archivedTo"]
                .as_str()
                .unwrap()
                .starts_with(&s.root.paths.archive)
        );
        let cmds = s.fake.ran();
        let deletes: Vec<&String> = cmds
            .iter()
            .filter(|c| c.starts_with("ufw --force delete"))
            .collect();
        assert_eq!(deletes, ["ufw --force delete 3", "ufw --force delete 2"]);
        assert!(cmds.contains(&"userdel mc-survival".to_string()));
        assert!(
            cmds.iter()
                .any(|c| c.starts_with("tar -czf") && c.contains(&s.root.paths.archive))
        );
        assert!(!s.path("servers/survival").exists());
        assert!(crate::verbs::check_result("server.delete", &r).is_ok());
    }

    #[test]
    fn only_matches_rules_for_that_exact_server() {
        let line = "[ 4] 25566/tcp ALLOW IN Anywhere # flytower server survival-2\n";
        assert!(ufw_rule_numbers(line, "survival").is_empty());
        assert_eq!(
            ufw_rule_numbers("[12] 1/tcp ALLOW # flytower server a\n", "a"),
            [12]
        );
    }

    #[test]
    fn restores_permissions_without_following_links() {
        let s = Setup::new(vec![("id -u mc-survival", absent())]);
        create("survival", 25565, 6144, 25, &s.ctx()).unwrap();
        s.fake.clear();
        permissions("survival", &s.ctx()).unwrap();
        let dir = s.path("servers/survival");
        assert_eq!(
            s.fake.ran(),
            [
                format!("chgrp -R --no-dereference flytower {}", dir.display()),
                format!("chmod -R g+rwX,o-rwx {}", dir.display()),
            ]
        );
        let mode = std::os::unix::fs::PermissionsExt::mode(
            &std::fs::metadata(&dir).unwrap().permissions(),
        );
        assert_eq!(mode & 0o2000, 0o2000, "the folder is setgid");
        assert_eq!(
            permissions("nope", &s.ctx()).unwrap_err().code,
            ErrorCode::NotFound
        );
    }

    #[test]
    fn configure_waits_for_a_java_update_and_keeps_what_it_wrote() {
        let s = Setup::new(vec![("id -u mc-survival", absent())]);
        create("survival", 25565, 6144, 25, &s.ctx()).unwrap();
        let env_path = s.path("etc/servers/survival.env");
        let newer = crate::handlers::testing::fake_java(
            &s.root.paths.runtimes,
            "temurin-25.0.2+10",
            "25.0.2+10",
        );
        // An update of Java 25 is running: it holds the lock while it rewrites the env file.
        let lock = runtime::lock_for(25);
        let held = runtime::hold(&lock);
        // What the update read before rewriting: without the lock, configure would write in
        // between and the update would then undo its memory change, or the other way round.
        let env = fs::read_to_string(&env_path).unwrap();
        std::thread::scope(|scope| {
            let ctx = s.ctx();
            let configuring = scope
                .spawn(move || configure("survival", Some(2048), None, None, None, None, &ctx));
            std::thread::sleep(std::time::Duration::from_millis(100));
            let old = format!("{}/temurin-25", s.root.paths.runtimes);
            fs::write(&env_path, env.replace(&old, &newer.to_string_lossy())).unwrap();
            drop(held);
            configuring.join().unwrap().unwrap();
        });
        let env = fs::read_to_string(&env_path).unwrap();
        assert!(
            env.contains(&format!("JAVA_HOME={}\n", newer.display())),
            "{env}"
        );
        assert!(env.contains("HEAP_MB=2048"));
    }

    #[test]
    fn configures_memory_keeping_java() {
        let s = Setup::new(vec![("id -u mc-survival", absent())]);
        create("survival", 25565, 6144, 25, &s.ctx()).unwrap();
        configure("survival", Some(2048), None, None, None, None, &s.ctx()).unwrap();
        let env = fs::read_to_string(s.path("etc/servers/survival.env")).unwrap();
        assert!(env.contains(&format!("JAVA_HOME={}/temurin-25", s.root.paths.runtimes)));
        assert!(env.contains("HEAP_MB=2048"));
        let limits =
            fs::read_to_string(s.path("systemd/flytower-mc@survival.service.d/limits.conf"))
                .unwrap();
        assert!(limits.contains("MemoryMax=3072M"));
    }

    #[test]
    fn refuses_an_empty_java_home_like_bun() {
        let s = Setup::new(vec![("id -u mc-survival", absent())]);
        create("survival", 25565, 6144, 25, &s.ctx()).unwrap();
        let env = s.path("etc/servers/survival.env");
        fs::write(&env, "JAVA_HOME=\nHEAP_MB=6144\n").unwrap();
        let err = configure("survival", Some(2048), None, None, None, None, &s.ctx()).unwrap_err();
        assert_eq!(err.code, ErrorCode::Failed);
        assert!(err.message.ends_with("has no JAVA_HOME"), "{}", err.message);
        // And the file is left as it was.
        assert_eq!(
            fs::read_to_string(&env).unwrap(),
            "JAVA_HOME=\nHEAP_MB=6144\n"
        );
    }

    #[test]
    fn switches_java_keeping_the_heap() {
        let s = Setup::new(vec![("id -u mc-survival", absent())]);
        create("survival", 25565, 6144, 25, &s.ctx()).unwrap();
        let err = configure("survival", None, None, Some(21), None, None, &s.ctx()).unwrap_err();
        assert!(err.message.contains("Java 21 is not installed"));
        // The newest build of a major is the one servers get.
        let runtimes = &s.root.paths.runtimes;
        crate::handlers::testing::fake_java(runtimes, "temurin-21", "21.0.5+11");
        crate::handlers::testing::fake_java(runtimes, "temurin-21.0.6+7", "21.0.6+7");
        configure("survival", None, None, Some(21), None, None, &s.ctx()).unwrap();
        let env = fs::read_to_string(s.path("etc/servers/survival.env")).unwrap();
        assert!(env.contains(&format!("JAVA_HOME={runtimes}/temurin-21.0.6+7\n")));
        assert!(env.contains("HEAP_MB=6144"));
    }

    #[test]
    fn turns_the_probe_on_and_off_only_when_the_release_has_it() {
        let s = Setup::new(vec![("id -u mc-survival", absent())]);
        create("survival", 25565, 6144, 25, &s.ctx()).unwrap();
        let env_path = s.path("etc/servers/survival.env");
        let ctx = s.ctx();
        // No jar in this release: the server starts as before.
        configure("survival", None, None, None, None, Some(true), &ctx).unwrap();
        assert!(!fs::read_to_string(&env_path).unwrap().contains("PROBE="));

        let jar = probe_jar(&ctx.paths);
        fs::create_dir_all(jar.parent().unwrap()).unwrap();
        fs::write(&jar, b"jar").unwrap();
        configure("survival", None, None, None, None, Some(true), &ctx).unwrap();
        let flag = probe_flag(&ctx.paths, "survival");
        assert!(
            fs::read_to_string(&env_path)
                .unwrap()
                .contains(&format!("PROBE={flag}\n"))
        );
        // Other changes keep it.
        configure("survival", Some(2048), None, None, None, None, &ctx).unwrap();
        assert!(
            fs::read_to_string(&env_path)
                .unwrap()
                .contains(&format!("PROBE={flag}\n"))
        );
        configure("survival", None, None, None, None, Some(false), &ctx).unwrap();
        assert!(!fs::read_to_string(&env_path).unwrap().contains("PROBE="));
    }

    #[test]
    fn sets_the_start_line_and_keeps_it() {
        let s = Setup::new(vec![("id -u mc-survival", absent())]);
        create("survival", 25565, 6144, 25, &s.ctx()).unwrap();
        let env_path = s.path("etc/servers/survival.env");
        assert!(!fs::read_to_string(&env_path).unwrap().contains("LAUNCH="));
        let args = "@libraries/net/neoforged/neoforge/26.3.0.119/unix_args.txt";
        configure("survival", None, None, None, Some(args), None, &s.ctx()).unwrap();
        let env = fs::read_to_string(&env_path).unwrap();
        assert!(env.contains(&format!("LAUNCH={args}\n")), "{env}");
        assert!(env.contains("HEAP_MB=6144"));
        // Other changes keep it.
        configure("survival", Some(2048), None, None, None, None, &s.ctx()).unwrap();
        let env = fs::read_to_string(&env_path).unwrap();
        assert!(env.contains(&format!("LAUNCH={args}\n")), "{env}");
        // Back to the default leaves the line out.
        configure(
            "survival",
            None,
            None,
            None,
            Some("-jar server.jar"),
            None,
            &s.ctx(),
        )
        .unwrap();
        assert!(!fs::read_to_string(&env_path).unwrap().contains("LAUNCH="));
    }

    #[test]
    fn runs_an_installer_as_the_server_in_its_folder() {
        let s = Setup::new(vec![("id -u mc-survival", absent())]);
        create("survival", 25565, 6144, 25, &s.ctx()).unwrap();
        let args = vec!["--install-server".to_string(), ".".to_string()];
        // Nothing to run yet.
        let err = install("survival", &args, None, &s.ctx()).unwrap_err();
        assert!(err.message.contains("isn't there"), "{}", err.message);
        let folder = s.path("servers/survival").join(INSTALL_DIR);
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join(INSTALLER_JAR), "jar").unwrap();
        s.fake.clear();
        install("survival", &args, None, &s.ctx()).unwrap();
        let ran = s.fake.ran();
        let line = ran.iter().find(|r| r.starts_with("systemd-run ")).unwrap();
        let folder = folder.display();
        for part in [
            "--uid=mc-survival",
            "--gid=mc-survival",
            &format!("--working-directory={folder}"),
            &format!("ReadWritePaths={folder}"),
            "ProtectSystem=strict",
            "NoNewPrivileges=yes",
            "InaccessiblePaths=-",
            "/temurin-25/bin/java -jar installer.jar --install-server .",
        ] {
            assert!(line.contains(part), "{part} in {line}");
        }
    }

    #[test]
    fn refuses_an_install_folder_that_is_a_link() {
        let s = Setup::new(vec![("id -u mc-survival", absent())]);
        create("survival", 25565, 6144, 25, &s.ctx()).unwrap();
        let elsewhere = s.path("elsewhere");
        fs::create_dir_all(&elsewhere).unwrap();
        fs::write(elsewhere.join(INSTALLER_JAR), "jar").unwrap();
        let staging = s.path("servers/survival/.flytower-staging");
        fs::create_dir_all(&staging).unwrap();
        std::os::unix::fs::symlink(&elsewhere, staging.join("install")).unwrap();
        let err = install("survival", &["x".to_string()], Some(25), &s.ctx()).unwrap_err();
        assert!(err.message.contains("isn't there"), "{}", err.message);
    }

    #[test]
    fn swaps_the_firewall_rule_for_a_new_port() {
        let status = "Status: active\n\
                      [ 1] 22/tcp                     ALLOW IN    Anywhere\n\
                      [ 2] 25565/tcp                  ALLOW IN    Anywhere                   # flytower server survival\n";
        let s = Setup::new(vec![
            ("id -u mc-survival", absent()),
            ("ufw status numbered", out(status)),
        ]);
        create("survival", 25565, 6144, 25, &s.ctx()).unwrap();
        s.fake.clear();
        configure("survival", None, Some(25570), None, None, None, &s.ctx()).unwrap();
        assert_eq!(
            s.fake.ran(),
            [
                "ufw status numbered",
                "ufw --force delete 2",
                "ufw allow 25570/tcp comment flytower server survival"
            ]
        );
        let s = Setup::new(vec![]);
        assert_eq!(
            configure("survival", None, Some(30000), None, None, None, &s.ctx())
                .unwrap_err()
                .code,
            ErrorCode::NotFound
        );
    }

    #[test]
    fn refreshes_the_template_only_when_it_differs() {
        let s = Setup::new(vec![]);
        assert!(!refresh_template(&s.ctx()).unwrap());
        assert!(s.fake.ran().is_empty());

        let file = s.path("systemd/flytower-mc@.service");
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(
            &file,
            "# an older template\n[Service]\nRestart=on-failure\n",
        )
        .unwrap();
        assert!(refresh_template(&s.ctx()).unwrap());
        let unit = fs::read_to_string(&file).unwrap();
        assert!(unit.contains("StartLimitIntervalSec=600") && unit.contains("StartLimitBurst=3"));
        assert_eq!(s.fake.ran(), ["systemctl daemon-reload"]);

        s.fake.clear();
        assert!(!refresh_template(&s.ctx()).unwrap());
        assert!(s.fake.ran().is_empty());
    }
}
