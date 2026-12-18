//! Installing and updating Java: Eclipse Temurin from the Adoptium API (not apt), checked
//! against the SHA-256 it publishes, unpacked into a hidden staging folder and renamed into
//! place, so a half-finished install is never visible.
//!
//! Each build has its own folder, named after its version (`temurin-21.0.6+7.0.LTS`), and the
//! newest build of a major is the current one. Servers name their build in `JAVA_HOME` in their
//! env file, which systemd reads only when a server starts: an update installs the new build
//! beside the old, points the env files at it, and running servers switch at their next start.
//! A running JVM keeps loading files from its folder by path, so an old build is removed only
//! once no env file names it and no process runs from it. Folders called `temurin-<major>`,
//! from before builds had versioned folders, are builds like any other.

use std::cmp::Ordering as Order;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde_json::{Value, json};

use super::Context;
use super::files::{mkdir, read, remove, write};
use crate::envelope::{AgentError, ErrorCode};
use crate::fetch::download_verified;

const ADOPTIUM: &str = "https://api.adoptium.net/v3/assets/latest";
const MARKER: &str = ".flytower-runtime.json";
const STAGING: &str = ".staging-";

fn adoptium_arch(arch: &str) -> Result<&'static str, AgentError> {
    match arch {
        "x86_64" => Ok("x64"),
        "aarch64" => Ok("aarch64"),
        other => Err(AgentError::new(
            ErrorCode::Failed,
            format!("unsupported CPU architecture {other}"),
        )),
    }
}

struct Asset {
    link: String,
    checksum: String,
    version: String,
}

fn latest_asset(ctx: &Context, major: i64) -> Result<Asset, AgentError> {
    let arch = adoptium_arch(&ctx.arch)?;
    // Prefer the smaller JRE; some releases only publish a JDK.
    for image in ["jre", "jdk"] {
        let url = format!(
            "{ADOPTIUM}/{major}/hotspot?architecture={arch}&image_type={image}&os=linux&vendor=eclipse"
        );
        let body = ctx
            .fetch
            .text(&url)
            .map_err(|e| AgentError::new(ErrorCode::Failed, format!("GET {url} failed: {e}")))?;
        let assets: Value = serde_json::from_str(&body).map_err(|_| {
            AgentError::new(ErrorCode::Failed, format!("GET {url} didn't return JSON"))
        })?;
        let found = assets.as_array().into_iter().flatten().find_map(|a| {
            let package = a.get("binary")?.get("package")?;
            let link = package.get("link")?.as_str()?;
            if !link.ends_with(".tar.gz") {
                return None;
            }
            Some(Asset {
                link: link.to_string(),
                checksum: package
                    .get("checksum")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .into(),
                version: a.get("version")?.get("semver")?.as_str()?.to_string(),
            })
        });
        if let Some(asset) = found {
            if !is_folder_safe(&asset.version) || major_of(&asset.version) != Some(major) {
                return Err(AgentError::new(
                    ErrorCode::Failed,
                    format!("Adoptium named an unexpected version {:?}", asset.version),
                ));
            }
            return Ok(asset);
        }
    }
    Err(AgentError::new(
        ErrorCode::NotFound,
        format!("no Temurin {major} build for {arch}"),
    ))
}

/// A version can name a folder: like 21.0.6+7.0.LTS, nothing that could climb out.
fn is_folder_safe(version: &str) -> bool {
    !version.is_empty()
        && version.len() <= 64
        && version.starts_with(|c: char| c.is_ascii_digit())
        && !version.contains("..")
        && version
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._+-".contains(&b))
}

/// The major in a version like 21.0.6+7 or 25+36.
fn major_of(version: &str) -> Option<i64> {
    let digits: String = version.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok()
}

/// Compares Temurin versions like 21.0.5+11.0.LTS, as the panel does: only the numbers count,
/// and the version part is padded to four numbers before the build number, so 25+36 is
/// 25.0.0.0 build 36.
#[must_use]
pub fn compare_java(a: &str, b: &str) -> Order {
    fn nums(v: &str) -> Vec<u64> {
        let numbers = |s: &str| -> Vec<u64> {
            s.split(|c: char| !c.is_ascii_digit())
                .filter(|p| !p.is_empty())
                .map(|p| p.parse().unwrap_or(u64::MAX))
                .collect()
        };
        let (ver, build) = v.split_once('+').unwrap_or((v, ""));
        let mut out = numbers(ver);
        out.resize(4, 0);
        out.truncate(4);
        out.extend(numbers(build));
        out
    }
    let (left, right) = (nums(a), nums(b));
    for i in 0..left.len().max(right.len()) {
        let order = left.get(i).unwrap_or(&0).cmp(right.get(i).unwrap_or(&0));
        if order != Order::Equal {
            return order;
        }
    }
    Order::Equal
}

/// One installed build of Java.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Build {
    pub major: i64,
    pub version: String,
    pub home: PathBuf,
}

/// Every finished build, read from the markers inside them. Staging folders are hidden and
/// have no business here.
#[must_use]
pub fn builds(ctx: &Context) -> Vec<Build> {
    let dir = Path::new(&ctx.paths.runtimes);
    let Ok(entries) = std::fs::read_dir(dir) else {
        return vec![];
    };
    let mut out: Vec<Build> = entries
        .filter_map(|e| {
            let name = e.ok()?.file_name().into_string().ok()?;
            let rest = name.strip_prefix("temurin-")?;
            let home = dir.join(&name);
            if !home.join("bin").join("java").exists() {
                return None;
            }
            let marker: Value = serde_json::from_str(&read(&home.join(MARKER))?).ok()?;
            let version = marker.get("version")?.as_str()?.to_string();
            // A versioned folder's name must agree with its marker.
            let major = major_of(&version)?;
            let legacy = rest == major.to_string();
            (legacy || rest == version).then_some(Build {
                major,
                version,
                home,
            })
        })
        .collect();
    out.sort_by(|a, b| {
        a.major
            .cmp(&b.major)
            .then_with(|| compare_java(&a.version, &b.version))
    });
    out
}

/// The newest build of a major.
#[must_use]
pub fn current(ctx: &Context, major: i64) -> Option<Build> {
    builds(ctx).into_iter().rev().find(|b| b.major == major)
}

fn unpack(ctx: &Context, asset: &Asset, archive: &Path, staging: &Path) -> Result<(), AgentError> {
    remove(staging)?;
    mkdir(staging, 0o755)?;
    download_verified(ctx.fetch.as_ref(), &asset.link, archive, &asset.checksum)?;
    let (archive, staging_s) = (archive.to_string_lossy(), staging.to_string_lossy());
    let tar = ctx.exec.run(
        "tar",
        &[
            "-xzf",
            &archive,
            "-C",
            &staging_s,
            "--strip-components=1",
            "--no-same-owner",
        ],
    );
    if tar.code != 0 {
        return Err(AgentError::new(
            ErrorCode::Failed,
            format!("could not unpack Java: {}", tar.stderr.trim()),
        ));
    }
    if !staging.join("bin").join("java").exists() {
        return Err(AgentError::new(
            ErrorCode::Failed,
            "unpacked Java has no bin/java",
        ));
    }
    let marker = json!({ "vendor": "temurin", "version": asset.version }).to_string();
    write(&staging.join(MARKER), &marker, 0o666)
}

/// Downloads a build into its own folder.
fn install_build(ctx: &Context, asset: &Asset) -> Result<PathBuf, AgentError> {
    let runtimes = Path::new(&ctx.paths.runtimes);
    mkdir(runtimes, 0o755)?;
    let home = runtimes.join(format!("temurin-{}", asset.version));
    let staging = runtimes.join(format!("{STAGING}{}", staging_suffix()));
    let archive = PathBuf::from(format!("{}.tar.gz", staging.display()));
    let result = unpack(ctx, asset, &archive, &staging).and_then(|()| {
        // Only a folder without a finished build can be here: builds() skips it.
        remove(&home)?;
        std::fs::rename(&staging, &home).map_err(|e| {
            AgentError::new(
                ErrorCode::Failed,
                format!("can't move Java into place: {e}"),
            )
        })
    });
    // Whatever happened, leave nothing half-done behind.
    let _ = remove(&archive);
    let _ = remove(&staging);
    result.map(|()| home)
}

/// One lock per Java version, so an install, an update and a clean-up of one major take turns:
/// two servers created at once then share one download.
pub(crate) fn lock_for(major: i64) -> Arc<Mutex<()>> {
    static LOCKS: Mutex<BTreeMap<i64, Arc<Mutex<()>>>> = Mutex::new(BTreeMap::new());
    let mut locks = LOCKS.lock().unwrap_or_else(PoisonError::into_inner);
    Arc::clone(locks.entry(major).or_default())
}

pub(crate) fn hold(lock: &Mutex<()>) -> MutexGuard<'_, ()> {
    lock.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Every install gets its own staging folder, even within one process.
fn staging_suffix() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    format!(
        "{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}

fn home_str(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

/// `runtime.install`. Idempotent: if any build of the major is installed it answers
/// `alreadyInstalled` with the current one.
///
/// # Errors
/// `not_found` with no build for this machine, `failed` if a step fails.
pub fn install(major: i64, ctx: &Context) -> Result<Value, AgentError> {
    let lock = lock_for(major);
    let _held = hold(&lock);
    if let Some(b) = current(ctx, major) {
        return Ok(
            json!({ "javaHome": home_str(&b.home), "version": b.version, "alreadyInstalled": true }),
        );
    }
    let asset = latest_asset(ctx, major)?;
    let home = install_build(ctx, &asset)?;
    Ok(json!({ "javaHome": home_str(&home), "version": asset.version, "alreadyInstalled": false }))
}

/// Servers' env files: name, path and text.
fn env_files(ctx: &Context) -> Vec<(String, PathBuf, String)> {
    let dir = Path::new(&ctx.paths.config).join("servers");
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return vec![];
    };
    let mut out: Vec<_> = entries
        .filter_map(|e| {
            let path = e.ok()?.path();
            let name = path
                .file_name()?
                .to_str()?
                .strip_suffix(".env")?
                .to_string();
            let text = read(&path)?;
            Some((name, path, text))
        })
        .collect();
    out.sort();
    out
}

fn env_value<'a>(env: &'a str, key: &str) -> Option<&'a str> {
    env.lines()
        .find_map(|l| l.strip_prefix(key)?.strip_prefix('='))
}

/// The major of the build a `JAVA_HOME` names, if it names one.
pub(crate) fn major_of_home(ctx: &Context, java_home: &str) -> Option<i64> {
    build_of(&builds(ctx), Path::new(java_home)).map(|b| b.major)
}

/// The build a path is inside of, if any.
fn build_of<'a>(builds: &'a [Build], path: &Path) -> Option<&'a Build> {
    builds.iter().find(|b| path.starts_with(&b.home))
}

/// Points a server's env file at another build, keeping everything else in it.
fn set_java_home(path: &Path, text: &str, home: &Path) -> Result<(), AgentError> {
    let mut lines: Vec<String> = text
        .lines()
        .map(|l| {
            if l.starts_with("JAVA_HOME=") {
                format!("JAVA_HOME={}", home.display())
            } else {
                l.to_string()
            }
        })
        .collect();
    if !text.lines().any(|l| l.starts_with("JAVA_HOME=")) {
        lines.insert(
            usize::from(lines.first().is_some_and(|l| l.starts_with('#'))),
            format!("JAVA_HOME={}", home.display()),
        );
    }
    write(path, &(lines.join("\n") + "\n"), 0o644)
}

/// What runs from the runtimes folder now: each process's real executable (the kernel resolves
/// links in `/proc/<pid>/exe`) and the server it belongs to, from its cgroup.
fn running(ctx: &Context) -> Vec<(PathBuf, Option<String>)> {
    let proc = Path::new(&ctx.paths.system).join("proc");
    let runtimes = std::fs::canonicalize(&ctx.paths.runtimes)
        .unwrap_or_else(|_| PathBuf::from(&ctx.paths.runtimes));
    let Ok(entries) = std::fs::read_dir(&proc) else {
        return vec![];
    };
    entries
        .filter_map(|e| {
            let dir = e.ok()?.path();
            if !dir
                .file_name()?
                .to_str()?
                .bytes()
                .all(|b| b.is_ascii_digit())
            {
                return None;
            }
            let exe = std::fs::read_link(dir.join("exe")).ok()?;
            let exe = exe.to_string_lossy();
            let exe = PathBuf::from(exe.strip_suffix(" (deleted)").unwrap_or(&exe));
            if !exe.starts_with(&runtimes) {
                return None;
            }
            let server = read(&dir.join("cgroup")).and_then(|c| {
                let (_, rest) = c.split_once("flytower-mc@")?;
                let (name, _) = rest.split_once(".service")?;
                Some(name.to_string())
            });
            Some((exe, server))
        })
        .collect()
}

/// Builds compared by their real folders, since `/proc` shows real paths.
fn real(builds: &[Build]) -> Vec<Build> {
    builds
        .iter()
        .map(|b| Build {
            home: std::fs::canonicalize(&b.home).unwrap_or_else(|_| b.home.clone()),
            ..b.clone()
        })
        .collect()
}

/// Removes the builds of `major` that aren't current, no env file names and nothing runs from.
/// The caller holds the major's lock.
fn prune_major(ctx: &Context, major: i64) -> Vec<Build> {
    let all = builds(ctx);
    let Some(newest) = all.iter().rev().find(|b| b.major == major).cloned() else {
        return vec![];
    };
    let named: Vec<PathBuf> = env_files(ctx)
        .iter()
        .filter_map(|(_, _, text)| env_value(text, "JAVA_HOME").map(PathBuf::from))
        .collect();
    let exes: Vec<PathBuf> = running(ctx).into_iter().map(|(exe, _)| exe).collect();
    let mut removed = vec![];
    for (b, r) in all.iter().zip(real(&all)) {
        if b.major != major || b.home == newest.home {
            continue;
        }
        let in_use = named
            .iter()
            .any(|n| n.starts_with(&b.home) || n.starts_with(&r.home))
            || exes.iter().any(|e| e.starts_with(&r.home));
        if !in_use && remove(&b.home).is_ok() {
            removed.push(b.clone());
        }
    }
    removed
}

fn removed_json(removed: &[Build]) -> Value {
    removed
        .iter()
        .map(|b| json!({ "major": b.major, "version": b.version }))
        .collect()
}

/// `runtime.update`: installs Adoptium's newest build of a major beside the old one and points
/// every server on that major at it. Nothing is stopped: running servers keep the build they
/// started with until their next start. Then removes builds nothing uses any more.
///
/// # Errors
/// `not_found` if the major isn't installed or has no build for this machine, `failed` if a
/// step fails.
pub fn update(major: i64, ctx: &Context) -> Result<Value, AgentError> {
    let lock = lock_for(major);
    let _held = hold(&lock);
    let Some(old) = current(ctx, major) else {
        return Err(AgentError::new(
            ErrorCode::NotFound,
            format!("Java {major} is not installed"),
        ));
    };
    let asset = latest_asset(ctx, major)?;
    let (home, updated) = if compare_java(&asset.version, &old.version) == Order::Greater {
        (install_build(ctx, &asset)?, true)
    } else {
        (old.home.clone(), false)
    };
    // Every server on this major names the current build, also after an earlier update that
    // stopped halfway.
    let all = builds(ctx);
    let mut servers = vec![];
    for (name, path, text) in env_files(ctx) {
        let Some(java) = env_value(&text, "JAVA_HOME").filter(|v| !v.is_empty()) else {
            continue;
        };
        let java = Path::new(java);
        if java == home || build_of(&all, java).is_none_or(|b| b.major != major) {
            continue;
        }
        set_java_home(&path, &text, &home)?;
        servers.push(name);
    }
    let removed = prune_major(ctx, major);
    let version = if updated {
        asset.version
    } else {
        old.version.clone()
    };
    Ok(json!({
        "javaHome": home_str(&home),
        "version": version,
        "previous": if updated { Value::from(old.version) } else { Value::Null },
        "updated": updated,
        "servers": servers,
        "removed": removed_json(&removed),
    }))
}

/// `runtime.prune`: removes every build that isn't the current one of its major, isn't named by
/// a server's env file and isn't running, and says which build each running server is on.
#[must_use]
pub fn prune(ctx: &Context) -> Value {
    let majors: BTreeSet<i64> = builds(ctx).iter().map(|b| b.major).collect();
    let mut removed = vec![];
    for major in majors {
        let lock = lock_for(major);
        let _held = hold(&lock);
        removed.extend(prune_major(ctx, major));
    }
    let all = builds(ctx);
    let real = real(&all);
    let mut on: BTreeMap<String, Value> = BTreeMap::new();
    for (exe, server) in running(ctx) {
        let (Some(server), Some(b)) = (server, build_of(&real, &exe)) else {
            continue;
        };
        on.insert(server, json!({ "major": b.major, "version": b.version }));
    }
    json!({ "removed": removed_json(&removed), "running": on })
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::process::Command;
    use std::sync::{Arc, Mutex};

    use super::*;
    use crate::exec::RealExec;
    use crate::fetch::{Fetch, sha256_file};
    use crate::handlers::testing::{Fake, TempRoot, fake_java};

    /// Serves text and files from tables, and records what was asked for.
    #[derive(Default)]
    struct Web {
        text: BTreeMap<String, String>,
        files: BTreeMap<String, PathBuf>,
        seen: Mutex<Vec<String>>,
    }

    impl Fetch for Web {
        fn text(&self, url: &str) -> Result<String, String> {
            self.seen.lock().unwrap().push(url.into());
            let hit = self.text.iter().find(|(k, _)| url.starts_with(k.as_str()));
            hit.map(|(_, v)| v.clone()).ok_or_else(|| "404".into())
        }
        fn save(&self, url: &str, dest: &Path) -> Result<(), String> {
            self.seen.lock().unwrap().push(url.into());
            let src = self.files.get(url).ok_or("404")?;
            std::fs::copy(src, dest)
                .map(drop)
                .map_err(|e| e.to_string())
        }
    }

    fn setup(checksum: Option<&str>) -> (TempRoot, Context, Arc<Web>) {
        let root = TempRoot::new("runtime");
        let src = Path::new(&root.paths.state).join("src/jdk-25.0.1+8-jre/bin");
        std::fs::create_dir_all(&src).unwrap();
        std::fs::write(src.join("java"), "#!/bin/sh\n").unwrap();
        let tarball = Path::new(&root.paths.state).join("jre.tar.gz");
        let status = Command::new("tar")
            .arg("-czf")
            .arg(&tarball)
            .arg("-C")
            .arg(Path::new(&root.paths.state).join("src"))
            .arg("jdk-25.0.1+8-jre")
            .status()
            .unwrap();
        assert!(status.success());
        let sha = checksum.map_or_else(|| sha256_file(&tarball).unwrap(), str::to_string);
        let listing = json!([{
            "binary": { "package": { "link": "https://dl.example/jre.tar.gz", "checksum": sha, "name": "jre.tar.gz" } },
            "version": { "semver": "25.0.1+8" },
        }]);
        let web = Arc::new(Web {
            text: [("https://api.adoptium.net/".to_string(), listing.to_string())].into(),
            files: [("https://dl.example/jre.tar.gz".to_string(), tarball)].into(),
            seen: Mutex::default(),
        });
        let mut ctx = Fake::new(vec![]).context(&root.paths);
        ctx.exec = Arc::new(RealExec::default());
        ctx.fetch = Arc::clone(&web) as Arc<dyn Fetch>;
        ctx.arch = "x86_64".into();
        (root, ctx, web)
    }

    #[test]
    fn downloads_verifies_and_unpacks_then_is_idempotent() {
        let (root, ctx, web) = setup(None);
        let home = format!("{}/temurin-25.0.1+8", root.paths.runtimes);
        let first = install(25, &ctx).unwrap();
        assert_eq!(
            first,
            json!({ "javaHome": home, "version": "25.0.1+8", "alreadyInstalled": false })
        );
        assert!(crate::verbs::check_result("runtime.install", &first).is_ok());
        assert!(Path::new(&home).join("bin/java").exists());
        let seen = web.seen.lock().unwrap().clone();
        assert!(
            seen[0].contains("/25/hotspot?architecture=x64&image_type=jre&os=linux&vendor=eclipse")
        );
        let second = install(25, &ctx).unwrap();
        assert_eq!(second["alreadyInstalled"], true);
        assert_eq!(second["version"], "25.0.1+8");
        // Nothing left over beside the runtime.
        let names: Vec<String> = std::fs::read_dir(&root.paths.runtimes)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, ["temurin-25.0.1+8"]);
    }

    #[test]
    fn two_installs_of_one_version_at_once_take_turns() {
        let (root, ctx, web) = setup(None);
        let results: Vec<Value> = std::thread::scope(|s| {
            let a = s.spawn(|| install(25, &ctx).unwrap());
            let b = s.spawn(|| install(25, &ctx).unwrap());
            vec![a.join().unwrap(), b.join().unwrap()]
        });
        let fresh = results
            .iter()
            .filter(|r| r["alreadyInstalled"] == false)
            .count();
        assert_eq!(fresh, 1, "{results:?}");
        let downloads = web
            .seen
            .lock()
            .unwrap()
            .iter()
            .filter(|u| u.ends_with(".tar.gz"))
            .count();
        assert_eq!(downloads, 1);
        let names: Vec<String> = std::fs::read_dir(&root.paths.runtimes)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, ["temurin-25.0.1+8"]);
    }

    #[test]
    fn staging_folders_differ_per_call() {
        assert_ne!(staging_suffix(), staging_suffix());
    }

    #[test]
    fn refuses_a_bad_checksum_and_leaves_nothing_behind() {
        let (root, ctx, _) = setup(Some(&"a".repeat(64)));
        let err = install(25, &ctx).unwrap_err();
        assert_eq!(err.code, ErrorCode::Failed);
        assert!(err.message.contains("checksum mismatch"), "{}", err.message);
        let left: Vec<_> = std::fs::read_dir(&root.paths.runtimes).unwrap().collect();
        assert!(left.is_empty());
    }

    #[test]
    fn refuses_a_missing_checksum_and_unknown_machines() {
        let (_root, ctx, _) = setup(Some(""));
        assert!(
            install(25, &ctx)
                .unwrap_err()
                .message
                .contains("no usable checksum")
        );
        let (_root, mut ctx, _) = setup(None);
        ctx.arch = "riscv64".into();
        assert!(install(25, &ctx).unwrap_err().message.contains("riscv64"));
    }

    fn env(root: &TempRoot, name: &str, java: &Path) -> PathBuf {
        let dir = Path::new(&root.paths.config).join("servers");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("{name}.env"));
        std::fs::write(
            &path,
            format!(
                "# Managed by Flytower.\nJAVA_HOME={}\nHEAP_MB=2048\nJVM_FLAGS=-XX:+UseG1GC\n",
                java.display()
            ),
        )
        .unwrap();
        path
    }

    /// A process in the fake `/proc`, running `exe` as part of `server`'s unit.
    fn process(root: &TempRoot, pid: u32, exe: &Path, server: &str) -> PathBuf {
        let dir = Path::new(&root.paths.system).join(format!("proc/{pid}"));
        std::fs::create_dir_all(&dir).unwrap();
        std::os::unix::fs::symlink(exe, dir.join("exe")).unwrap();
        std::fs::write(
            dir.join("cgroup"),
            format!("0::/system.slice/system-flytower\\x2dmc.slice/flytower-mc@{server}.service\n"),
        )
        .unwrap();
        dir
    }

    fn folders(root: &TempRoot) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(&root.paths.runtimes)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn an_old_style_folder_counts_as_installed() {
        let (root, ctx, web) = setup(None);
        let legacy = fake_java(&root.paths.runtimes, "temurin-25", "25.0.0+36");
        let r = install(25, &ctx).unwrap();
        assert_eq!(r["javaHome"], legacy.to_string_lossy().as_ref());
        assert_eq!(r["alreadyInstalled"], true);
        assert!(web.seen.lock().unwrap().is_empty());
    }

    #[test]
    fn update_installs_beside_and_switches_servers_at_their_next_start() {
        let (root, ctx, _) = setup(None);
        let rt = root.paths.runtimes.clone();
        let legacy = fake_java(&rt, "temurin-25", "25.0.0+36");
        let java21 = fake_java(&rt, "temurin-21.0.5+11", "21.0.5+11");
        let running = env(&root, "survival", &legacy);
        let stopped = env(&root, "creative", &legacy);
        let other = env(&root, "old", &java21);
        let proc = process(&root, 4242, &legacy.join("bin/java"), "survival");

        let r = update(25, &ctx).unwrap();
        assert!(
            crate::verbs::check_result("runtime.update", &r).is_ok(),
            "{r}"
        );
        let home = format!("{rt}/temurin-25.0.1+8");
        assert_eq!(
            r,
            json!({
                "javaHome": home, "version": "25.0.1+8", "previous": "25.0.0+36", "updated": true,
                "servers": ["creative", "survival"], "removed": [],
            })
        );
        for path in [&running, &stopped] {
            assert_eq!(
                std::fs::read_to_string(path).unwrap(),
                format!(
                    "# Managed by Flytower.\nJAVA_HOME={home}\nHEAP_MB=2048\nJVM_FLAGS=-XX:+UseG1GC\n"
                )
            );
        }
        // Another major is left alone, and the old build stays while survival runs from it.
        assert!(
            std::fs::read_to_string(&other)
                .unwrap()
                .contains("temurin-21.0.5+11\n")
        );
        assert_eq!(
            folders(&root),
            ["temurin-21.0.5+11", "temurin-25", "temurin-25.0.1+8"]
        );
        let p = prune(&ctx);
        assert!(
            crate::verbs::check_result("runtime.prune", &p).is_ok(),
            "{p}"
        );
        assert_eq!(
            p,
            json!({ "removed": [], "running": { "survival": { "major": 25, "version": "25.0.0+36" } } })
        );

        // survival restarts on the new build: the old one goes.
        std::fs::remove_dir_all(&proc).unwrap();
        process(&root, 4343, &Path::new(&home).join("bin/java"), "survival");
        assert_eq!(
            prune(&ctx),
            json!({
                "removed": [{ "major": 25, "version": "25.0.0+36" }],
                "running": { "survival": { "major": 25, "version": "25.0.1+8" } },
            })
        );
        assert_eq!(folders(&root), ["temurin-21.0.5+11", "temurin-25.0.1+8"]);

        // Up to date: nothing to do.
        let again = update(25, &ctx).unwrap();
        assert!(crate::verbs::check_result("runtime.update", &again).is_ok());
        assert_eq!(again["updated"], false);
        assert_eq!(again["previous"], Value::Null);
        assert_eq!(again["servers"], json!([]));
    }

    #[test]
    fn update_removes_an_old_build_at_once_when_nothing_runs_it() {
        let (root, ctx, _) = setup(None);
        let rt = root.paths.runtimes.clone();
        let old = fake_java(&rt, "temurin-25.0.0+36", "25.0.0+36");
        env(&root, "survival", &old);
        let r = update(25, &ctx).unwrap();
        assert_eq!(r["servers"], json!(["survival"]));
        assert_eq!(
            r["removed"],
            json!([{ "major": 25, "version": "25.0.0+36" }])
        );
        assert_eq!(folders(&root), ["temurin-25.0.1+8"]);
    }

    #[test]
    fn prune_keeps_current_builds_and_those_an_env_file_names() {
        let (root, ctx, _) = setup(None);
        let rt = root.paths.runtimes.clone();
        let named = fake_java(&rt, "temurin-17.0.10+7", "17.0.10+7");
        fake_java(&rt, "temurin-17.0.11+9", "17.0.11+9");
        fake_java(&rt, "temurin-21", "21.0.4+7");
        fake_java(&rt, "temurin-21.0.5+11", "21.0.5+11");
        fake_java(&rt, "temurin-25", "25.0.0+36");
        env(&root, "old", &named);
        // A folder whose marker disagrees with its name isn't a build, so it's never touched.
        fake_java(&rt, "temurin-8", "21.0.1+1");
        std::fs::create_dir_all(Path::new(&rt).join(".staging-1-0/bin")).unwrap();
        let p = prune(&ctx);
        assert_eq!(
            p["removed"],
            json!([{ "major": 21, "version": "21.0.4+7" }])
        );
        assert_eq!(
            folders(&root),
            [
                ".staging-1-0",
                "temurin-17.0.10+7",
                "temurin-17.0.11+9",
                "temurin-21.0.5+11",
                "temurin-25",
                "temurin-8"
            ]
        );
    }

    #[test]
    fn update_needs_an_installed_major_and_a_sensible_version() {
        let (_root, ctx, _) = setup(None);
        assert_eq!(update(25, &ctx).unwrap_err().code, ErrorCode::NotFound);
        let (root, ctx, _) = setup(None);
        fake_java(&root.paths.runtimes, "temurin-21", "21.0.4+7");
        // Adoptium answering with a build of another major is refused.
        let err = update(21, &ctx).unwrap_err();
        assert!(
            err.message.contains("unexpected version"),
            "{}",
            err.message
        );
    }

    #[test]
    fn compares_versions_like_the_panel() {
        use std::cmp::Ordering::{Equal, Greater, Less};
        assert_eq!(compare_java("21.0.6+7", "21.0.5+11"), Greater);
        assert_eq!(compare_java("21.0.5+11", "21.0.5+11.0.LTS"), Equal);
        assert_eq!(compare_java("25+36", "25.0.1+8"), Less);
        assert_eq!(compare_java("17.0.4.1+1", "17.0.4+8"), Greater);
        assert_eq!(compare_java("8.0.432+6", "8.0.432+6"), Equal);
    }

    #[test]
    fn only_plain_versions_name_folders() {
        for ok in ["21.0.6+7.0.LTS", "25+36", "8.0.432+6"] {
            assert!(is_folder_safe(ok), "{ok}");
        }
        for bad in ["", "../x", "21/..", "21 0", ".hidden", "21..0", "x21"] {
            assert!(!is_folder_safe(bad), "{bad}");
        }
    }
}
