//! Trying a test build (a pull request's, or a nightly of every experiment pull request) and
//! going back to a release afterwards.
//!
//! Test builds are signed with the test-build key, never the release key, and live under
//! `pr-<number>` or `nightly-<YYYY-MM-DD>` tags. Their migrations may never ship as they are,
//! so before the first one the panel's database is copied into the agent's own folder, and
//! going back puts that copy back. Moving from one test build to another puts it back too, so
//! each starts from the release's data; only a newer nightly, while on a nightly, keeps it.

use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::Context;
use super::files::remove;
use super::update::{
    archive_name, busy, current_version, exclusively, failed, fetch_release, installed,
    not_running, signed_sums, start_updater, unpack_build,
};
use crate::envelope::{AgentError, ErrorCode};
use crate::safe_fs::{Owner, copy_file, own_dir, read_small, write_atomic};
use crate::time::iso;
use crate::updater::DB_FILES;
use crate::verbs::{ExperimentState, is_build, is_version};
use crate::versions::compare;

/// Copies are root's alone, whoever owned the original.
const ROOT_ONLY: Owner = Owner {
    uid: 0,
    gid: 0,
    mode: 0o600,
};

const PANEL: &str = "flytower-panel.service";

/// What was copied, from which version, and who owned each file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Snapshot {
    from: String,
    at: String,
    files: Vec<SavedFile>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct SavedFile {
    name: String,
    uid: u32,
    gid: u32,
    mode: u32,
}

fn conflict(message: impl Into<String>) -> AgentError {
    AgentError::new(ErrorCode::Conflict, message)
}

/// The agent's own folder for the copy, which only root can change.
fn folder(ctx: &Context) -> PathBuf {
    Path::new(&ctx.paths.state).join("experiment")
}

fn read_snapshot(ctx: &Context) -> Option<Snapshot> {
    serde_json::from_str(&read_small(&folder(ctx).join("snapshot.json"))?).ok()
}

fn digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit())
}

/// The tag a test build's version belongs to: `1.6.0-pr.360.3` is `pr-360`, and
/// `1.6.0-nightly.20261218.1` is `nightly-2026-12-18`. `None` for releases.
#[must_use]
pub fn build_of(version: &str) -> Option<String> {
    if !is_version(version) {
        return None;
    }
    let (_, pre) = version.split_once('-')?;
    let parts: Vec<&str> = pre.split('.').collect();
    let tag = match parts.as_slice() {
        ["pr", n, run] if digits(n) && digits(run) => format!("pr-{n}"),
        ["nightly", d, run] if d.len() == 8 && digits(d) && digits(run) => {
            format!("nightly-{}-{}-{}", &d[..4], &d[4..6], &d[6..])
        }
        _ => return None,
    };
    is_build(&tag).then_some(tag)
}

fn is_nightly(tag: &str) -> bool {
    tag.starts_with("nightly-")
}

/// The test build running, if one is. Once a release is running again (and nothing is
/// switching), the copy of the database is no longer needed and goes.
#[must_use]
pub fn state(ctx: &Context) -> Option<ExperimentState> {
    let current = current_version(ctx);
    let Some(build) = build_of(&current) else {
        if !ctx.updating.load(Ordering::SeqCst) && busy(ctx).is_ok() {
            let _ = remove(&folder(ctx));
        }
        return None;
    };
    let snapshot = read_snapshot(ctx);
    Some(ExperimentState {
        build,
        version: current,
        from: snapshot.as_ref().map(|s| s.from.clone()),
        since: snapshot.map(|s| s.at),
    })
}

/// Refuses an ordinary update or rollback while a test build runs with a copy of the database
/// waiting: going back is `update.leave`, which puts the copy back first.
pub(crate) fn not_while_trying(ctx: &Context) -> Result<(), AgentError> {
    if build_of(&current_version(ctx)).is_some() && read_snapshot(ctx).is_some() {
        return Err(conflict(
            "a test build is running: go back to a release from it first, which puts the database back as it was",
        ));
    }
    Ok(())
}

/// The version this machine's archive has in a test build's sums, which must belong to `tag`.
fn version_in(ctx: &Context, sums: &str, tag: &str) -> Result<String, AgentError> {
    sums.lines()
        .filter_map(|line| {
            let name = line.split_whitespace().nth(1)?.trim_start_matches('*');
            let version = name.strip_prefix("flytower-")?.split("-linux-").next()?;
            (archive_name(ctx, version) == name).then(|| version.to_string())
        })
        .find(|v| build_of(v).as_deref() == Some(tag))
        .ok_or_else(|| failed(format!("{tag} has no build for this machine")))
}

fn stop_panel(ctx: &Context) -> Result<(), AgentError> {
    let r = ctx.exec.run("systemctl", &["stop", PANEL]);
    if r.code != 0 {
        return Err(failed(format!(
            "couldn't stop the panel: {}",
            r.stderr.trim()
        )));
    }
    Ok(())
}

/// Runs `step` with the panel stopped, starting it again if `step` fails: once the updater has
/// started, it starts the panel itself.
fn with_panel_stopped(
    ctx: &Context,
    step: impl FnOnce() -> Result<(), AgentError>,
) -> Result<(), AgentError> {
    stop_panel(ctx)?;
    step().inspect_err(|_| {
        let _ = ctx.exec.run("systemctl", &["start", PANEL]);
    })
}

/// Copies the panel's database (with the panel stopped) into the agent's folder.
fn take_snapshot(ctx: &Context, from: &str) -> Result<(), AgentError> {
    let dir = folder(ctx);
    remove(&dir)?;
    own_dir(Path::new(&ctx.paths.state), 0o700)
        .and_then(|()| own_dir(&dir, 0o700))
        .map_err(|e| failed(format!("can't use {}: {e}", dir.display())))?;
    let mut files = Vec::new();
    for name in DB_FILES {
        let src = Path::new(&ctx.paths.panel_data).join(name);
        match copy_file(&src, &dir.join(name), Some(ROOT_ONLY)) {
            Ok(o) => files.push(SavedFile {
                name: name.into(),
                uid: o.uid,
                gid: o.gid,
                mode: o.mode,
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(failed(format!("can't copy {}: {e}", src.display()))),
        }
    }
    if !files.iter().any(|f| f.name == DB_FILES[0]) {
        return Err(failed("there's no panel database to copy"));
    }
    let snapshot = Snapshot {
        from: from.into(),
        at: iso((ctx.now)()),
        files,
    };
    let json = serde_json::to_string_pretty(&snapshot).map_err(|e| failed(e.to_string()))?;
    write_atomic(&dir.join("snapshot.json"), &json, 0o600)
        .map_err(|e| failed(format!("can't record the copy: {e}")))
}

/// Puts the copy back (with the panel stopped). Files the copy didn't have go, so a `-wal` a
/// test build left isn't replayed into the old database.
fn restore(ctx: &Context, snapshot: &Snapshot) -> Result<(), AgentError> {
    let dir = folder(ctx);
    for name in DB_FILES {
        let dest = Path::new(&ctx.paths.panel_data).join(name);
        if let Some(f) = snapshot.files.iter().find(|f| f.name == name) {
            let owner = Owner {
                uid: f.uid,
                gid: f.gid,
                mode: f.mode,
            };
            copy_file(&dir.join(name), &dest, Some(owner))
                .map_err(|e| failed(format!("can't put back {}: {e}", dest.display())))?;
        } else {
            match std::fs::remove_file(&dest) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                    return Err(failed(format!("can't remove {}: {e}", dest.display())));
                }
                _ => {}
            }
        }
    }
    Ok(())
}

/// `update.try`: installs the test build under `tag`, copying the database first or putting
/// the copy back. The tag is already checked against the protocol's pattern.
///
/// # Errors
/// `conflict` if an update is running, the build is, or it was built before the release it
/// would start from; `failed` if any check fails.
pub fn try_build(tag: &str, ctx: &Context) -> Result<Value, AgentError> {
    let _lock = exclusively(ctx)?;
    busy(ctx)?;
    let sums = signed_sums(ctx, tag, &ctx.test_key, tag)?;
    let version = version_in(ctx, &sums, tag)?;
    not_running(ctx, &version)?;
    let current = current_version(ctx);
    let running = build_of(&current);
    let snapshot = running.as_ref().and_then(|_| read_snapshot(ctx));
    // A test build older than the release it would start from would meet a database it
    // doesn't know.
    let base = snapshot
        .as_ref()
        .map_or(current.as_str(), |s| s.from.as_str());
    if build_of(base).is_none() && compare(&version, base).is_le() {
        return Err(conflict(format!(
            "{tag} ({version}) was built before {base}; it needs a newer build"
        )));
    }
    unpack_build(ctx, tag, &version, &sums)?;
    let in_place = is_nightly(tag)
        && running.as_deref().is_some_and(is_nightly)
        && compare(&version, &current).is_gt();
    match snapshot {
        Some(_) if in_place => {}
        Some(s) => with_panel_stopped(ctx, || restore(ctx, &s))?,
        None => with_panel_stopped(ctx, || take_snapshot(ctx, &current))?,
    }
    start_updater(ctx, &version, false)?;
    Ok(json!({ "started": true }))
}

/// `update.leave`: goes back from a test build to a release, putting the database back as it
/// was before the first test build. The release may be older than the test build, but never
/// older than the release that was running before.
///
/// # Errors
/// `conflict` if no test build with a copy of the database is running, or the version is a
/// test build or too old; `failed` if any check fails.
pub fn leave(version: &str, ctx: &Context) -> Result<Value, AgentError> {
    let _lock = exclusively(ctx)?;
    busy(ctx)?;
    let current = current_version(ctx);
    if build_of(&current).is_none() {
        return Err(conflict("no test build is running"));
    }
    let snapshot = read_snapshot(ctx).ok_or_else(|| {
        conflict(format!(
            "{current} was installed by hand, so there's no copy of the database to put back; install a release with install.sh instead"
        ))
    })?;
    if build_of(version).is_some() {
        return Err(conflict(format!(
            "{version} is a test build; go back to a release"
        )));
    }
    if build_of(&snapshot.from).is_none() && compare(version, &snapshot.from).is_lt() {
        return Err(conflict(format!(
            "{version} is older than {}, the release that was running before",
            snapshot.from
        )));
    }
    not_running(ctx, version)?;
    if !installed(ctx).iter().any(|v| v == version) {
        fetch_release(ctx, version)?;
    }
    with_panel_stopped(ctx, || {
        restore(ctx, &snapshot)?;
        start_updater(ctx, version, true)
    })?;
    Ok(json!({ "started": true }))
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::os::unix::fs::MetadataExt;
    use std::process::Command;
    use std::sync::{Arc, Mutex};

    use super::*;
    use crate::entry_points::tests::machine;
    use crate::exec::{Exec, ExecResult, RealExec};
    use crate::fetch::{Fetch, sha256_file};
    use crate::handlers::testing::{Fake, TempRoot};
    use crate::release::tests::{sign, test_key};

    #[derive(Default)]
    struct Web {
        text: Mutex<BTreeMap<String, String>>,
        files: Mutex<BTreeMap<String, PathBuf>>,
    }

    impl Fetch for Web {
        fn text(&self, url: &str) -> Result<String, String> {
            let hit = self
                .text
                .lock()
                .unwrap()
                .iter()
                .find(|(k, _)| url.ends_with(k.as_str()))
                .map(|(_, v)| v.clone());
            hit.ok_or_else(|| "404".into())
        }
        fn save(&self, url: &str, dest: &Path) -> Result<(), String> {
            let hit = self
                .files
                .lock()
                .unwrap()
                .iter()
                .find(|(k, _)| url.ends_with(k.as_str()))
                .map(|(_, v)| v.clone());
            let src = hit.ok_or("404")?;
            std::fs::copy(src, dest)
                .map(drop)
                .map_err(|e| e.to_string())
        }
    }

    /// `tar` really runs; everything else goes to the fake.
    struct TarOnly(Fake);

    impl Exec for TarOnly {
        fn run(&self, file: &str, args: &[&str]) -> ExecResult {
            if file == "tar" {
                RealExec::default().run(file, args)
            } else {
                self.0.run(file, args)
            }
        }
    }

    struct Machine {
        root: TempRoot,
        fake: Fake,
        ctx: Context,
        web: Arc<Web>,
        prefix: PathBuf,
    }

    /// 0.4.0 running (0.5.0 installed too), a panel database, and an empty web.
    fn new_box() -> Machine {
        let root = TempRoot::new("experiment");
        let prefix = machine(&root);
        let data = Path::new(&root.paths.panel_data);
        std::fs::write(data.join("flytower.db"), "release data").unwrap();
        let fake = Fake::new(vec![]);
        let mut ctx = fake.context(&root.paths);
        ctx.exec = Arc::new(TarOnly(fake.clone()));
        ctx.releases_url = "https://releases.test".into();
        ctx.arch = "x86_64".into();
        let web = Arc::new(Web::default());
        ctx.fetch = Arc::clone(&web) as Arc<dyn Fetch>;
        let (_, pem) = test_key();
        ctx.test_key = pem.clone();
        ctx.release_key = pem;
        Machine {
            root,
            fake,
            ctx,
            web,
            prefix,
        }
    }

    impl Machine {
        /// Publishes `version` under `tag`, signed with the test key.
        fn publish(&self, tag: &str, version: &str) {
            let build = Path::new(&self.root.paths.state).join(format!("build-{version}"));
            let src = build.join(format!("flytower-{version}"));
            std::fs::create_dir_all(src.join("agent")).unwrap();
            std::fs::create_dir_all(src.join("bin")).unwrap();
            std::fs::write(src.join("VERSION"), version).unwrap();
            std::fs::write(src.join("agent/updater.js"), "").unwrap();
            std::fs::write(src.join("bin/bun"), "").unwrap();
            let name = format!("flytower-{version}-linux-amd64.tar.gz");
            let arm = format!("flytower-{version}-linux-arm64.tar.gz");
            let tgz = build.join(&name);
            let ok = Command::new("tar")
                .arg("-czf")
                .arg(&tgz)
                .arg("-C")
                .arg(&build)
                .arg(format!("flytower-{version}"))
                .status()
                .unwrap()
                .success();
            assert!(ok);
            let sums = format!(
                "{}  {arm}\n{}  {name}\n",
                "0".repeat(64),
                sha256_file(&tgz).unwrap()
            );
            let (key, _) = test_key();
            let sig = sign(&key, sums.as_bytes());
            self.web.text.lock().unwrap().extend([
                (format!("/{tag}/SHA256SUMS.sig"), sig),
                (format!("/{tag}/SHA256SUMS"), sums),
            ]);
            self.web
                .files
                .lock()
                .unwrap()
                .insert(format!("/{tag}/{name}"), tgz);
        }

        /// What the updater would do: point `current` at `version`, as if it came up healthy.
        fn switched_to(&self, version: &str) {
            let current = self.prefix.join("current");
            std::fs::remove_file(&current).unwrap();
            std::os::unix::fs::symlink(self.prefix.join("releases").join(version), &current)
                .unwrap();
            std::fs::remove_file(Path::new(&self.root.paths.state).join("update.json")).unwrap();
        }

        fn db(&self) -> String {
            std::fs::read_to_string(Path::new(&self.root.paths.panel_data).join("flytower.db"))
                .unwrap()
        }

        fn write_db(&self, file: &str, text: &str) {
            std::fs::write(Path::new(&self.root.paths.panel_data).join(file), text).unwrap();
        }
    }

    #[test]
    fn reads_the_build_from_a_version() {
        assert_eq!(build_of("1.6.0-pr.360.3").as_deref(), Some("pr-360"));
        assert_eq!(
            build_of("1.6.0-nightly.20261218.12").as_deref(),
            Some("nightly-2026-12-18")
        );
        for release in [
            "1.6.0",
            "1.6.0-beta.2",
            "1.6.0-pr.360",
            "1.6.0-pr.0.1",
            "x-pr.1.1",
        ] {
            assert_eq!(build_of(release), None, "{release}");
        }
    }

    #[test]
    fn tries_a_pull_request_copying_the_database_first() {
        let b = new_box();
        b.publish("pr-12", "0.5.0-pr.12.3");
        assert_eq!(
            try_build("pr-12", &b.ctx).unwrap(),
            json!({ "started": true })
        );
        // Unpacked beside the others, the panel stopped for the copy, then the updater started.
        assert!(b.prefix.join("releases/0.5.0-pr.12.3/VERSION").exists());
        let ran = b.fake.ran();
        assert_eq!(ran[0], "systemctl stop flytower-panel.service");
        assert!(ran[1].starts_with("systemd-run "), "{ran:?}");
        assert!(ran[1].ends_with(" 0.5.0-pr.12.3"), "{ran:?}");
        let copy = folder(&b.ctx).join("flytower.db");
        assert_eq!(std::fs::read_to_string(&copy).unwrap(), "release data");
        assert_eq!(std::fs::metadata(&copy).unwrap().mode() & 0o777, 0o600);
        // Once it runs, status says what it is and where it came from.
        b.switched_to("0.5.0-pr.12.3");
        let s = state(&b.ctx).unwrap();
        assert_eq!(
            (s.build.as_str(), s.version.as_str(), s.from.as_deref()),
            ("pr-12", "0.5.0-pr.12.3", Some("0.4.0"))
        );
        assert!(s.since.is_some());
    }

    #[test]
    fn refuses_a_build_signed_with_the_release_key_alone_or_not_matching_its_tag() {
        let mut b = new_box();
        b.publish("pr-12", "0.5.0-pr.12.3");
        b.ctx.test_key = crate::release::TEST_KEY.into();
        let err = try_build("pr-12", &b.ctx).unwrap_err();
        assert!(err.message.contains("signature"), "{}", err.message);
        let (_, pem) = test_key();
        b.ctx.test_key = pem;
        // A build of another pull request published under this tag.
        b.publish("pr-13", "0.5.0-pr.12.4");
        let err = try_build("pr-13", &b.ctx).unwrap_err();
        assert!(err.message.contains("no build"), "{}", err.message);
        assert!(b.fake.ran().is_empty());
    }

    #[test]
    fn refuses_a_build_older_than_the_release_running() {
        let b = new_box();
        b.publish("pr-9", "0.4.0-pr.9.1");
        let err = try_build("pr-9", &b.ctx).unwrap_err();
        assert_eq!(err.code, ErrorCode::Conflict);
        assert!(
            err.message.contains("built before 0.4.0"),
            "{}",
            err.message
        );
    }

    #[test]
    fn another_build_starts_from_the_copy_but_a_newer_nightly_keeps_the_data() {
        let b = new_box();
        b.publish("nightly-2026-12-18", "0.5.0-nightly.20261218.1");
        try_build("nightly-2026-12-18", &b.ctx).unwrap();
        b.switched_to("0.5.0-nightly.20261218.1");
        b.write_db("flytower.db", "nightly data");

        b.publish("nightly-2026-12-19", "0.5.0-nightly.20261219.1");
        b.fake.clear();
        try_build("nightly-2026-12-19", &b.ctx).unwrap();
        assert_eq!(b.db(), "nightly data");
        assert!(b.fake.ran()[0].starts_with("systemd-run "));
        b.switched_to("0.5.0-nightly.20261219.1");

        b.publish("pr-12", "0.5.0-pr.12.3");
        b.write_db("flytower.db-wal", "nightly wal");
        try_build("pr-12", &b.ctx).unwrap();
        assert_eq!(b.db(), "release data");
        let data = Path::new(&b.root.paths.panel_data);
        assert!(!data.join("flytower.db-wal").exists());
        b.switched_to("0.5.0-pr.12.3");
        // Still measured from the release that ran first.
        assert_eq!(state(&b.ctx).unwrap().from.as_deref(), Some("0.4.0"));
    }

    #[test]
    fn leaving_puts_the_database_back_and_goes_to_a_release() {
        let b = new_box();
        b.publish("pr-12", "0.5.0-pr.12.3");
        try_build("pr-12", &b.ctx).unwrap();
        b.switched_to("0.5.0-pr.12.3");
        b.write_db("flytower.db", "migrated by the pull request");
        // Ordinary updates and rollbacks are refused while it runs.
        let err = super::super::update::rollback("0.4.0", &b.ctx).unwrap_err();
        assert!(
            err.message.contains("test build is running"),
            "{}",
            err.message
        );
        assert_eq!(
            leave("0.5.0-pr.12.3", &b.ctx).unwrap_err().code,
            ErrorCode::Conflict
        );
        assert_eq!(
            leave("0.3.9", &b.ctx).unwrap_err().code,
            ErrorCode::Conflict
        );

        b.fake.clear();
        assert_eq!(leave("0.4.0", &b.ctx).unwrap(), json!({ "started": true }));
        assert_eq!(b.db(), "release data");
        let ran = b.fake.ran();
        assert_eq!(ran[0], "systemctl stop flytower-panel.service");
        assert!(ran[1].ends_with(" 0.4.0 --manual"), "{ran:?}");
        // Once the release runs, the copy goes.
        b.switched_to("0.4.0");
        assert_eq!(state(&b.ctx), None);
        assert!(!folder(&b.ctx).exists());
    }

    #[test]
    fn leaving_a_build_installed_by_hand_is_refused() {
        let b = new_box();
        b.publish("pr-12", "0.5.0-pr.12.3");
        // As install.sh --pr leaves it: the build unpacked and running, no copy.
        try_build("pr-12", &b.ctx).unwrap();
        b.switched_to("0.5.0-pr.12.3");
        remove(&folder(&b.ctx)).unwrap();
        let s = state(&b.ctx).unwrap();
        assert_eq!((s.from, s.since), (None, None));
        let err = leave("0.4.0", &b.ctx).unwrap_err();
        assert!(err.message.contains("installed by hand"), "{}", err.message);
        // But it can try another build, copying the database it has.
        b.publish("pr-13", "0.5.0-pr.13.1");
        try_build("pr-13", &b.ctx).unwrap();
        assert_eq!(
            read_snapshot(&b.ctx).unwrap().from,
            "0.5.0-pr.12.3".to_string()
        );
    }

    #[test]
    fn starts_the_panel_again_if_the_copy_fails() {
        let b = new_box();
        b.publish("pr-12", "0.5.0-pr.12.3");
        let data = Path::new(&b.root.paths.panel_data);
        std::fs::create_dir(data.join("flytower.db-wal")).unwrap();
        let err = try_build("pr-12", &b.ctx).unwrap_err();
        assert!(err.message.contains("can't copy"), "{}", err.message);
        assert_eq!(
            b.fake.ran(),
            [
                "systemctl stop flytower-panel.service",
                "systemctl start flytower-panel.service"
            ]
        );
    }
}
