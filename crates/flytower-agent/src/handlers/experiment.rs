//! Trying a test build (a pull request's, or a nightly of every experiment pull request) and
//! going back to a release afterwards.
//!
//! Test builds are signed with the test-build key, never the release key, and live under
//! `pr-<number>` or `nightly-<YYYY-MM-DD>` tags. Their migrations may never ship as they are,
//! so before the first one the panel's database is copied into the agent's own folder, and
//! going back puts that copy back. Moving from one test build to another puts it back too, so
//! each starts from the release's data; only a newer nightly, while on a nightly whose
//! migrations it has unchanged, keeps it.
//!
//! The panel asks for a switch and waits for the answer, so the agent answers once the build
//! is checked and unpacked, and only then stops the panel to copy or put back the database.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::Context;
use super::files::remove;
use super::update::{
    Exclusive, archive_name, busy, current_version, exclusively, failed, fetch_release, installed,
    not_running, signed_sums, start_updater, unpack_build,
};
use crate::envelope::{AgentError, ErrorCode};
use crate::fetch::sha256_hex;
use crate::safe_fs::{Owner, copy_file, own_dir, read_small, write_atomic};
use crate::time::iso;
use crate::updater::{DB_FILES, write_record};
use crate::verbs::{ExperimentState, UpdateRecord, UpdateState, is_build, is_version};
use crate::versions::compare;

/// Copies are root's alone, whoever owned the original.
const ROOT_ONLY: Owner = Owner {
    uid: 0,
    gid: 0,
    mode: 0o600,
};

const PANEL: &str = "flytower-panel.service";

/// How long a switch waits after answering, so the panel has its answer before it's stopped.
const GRACE: Duration = Duration::from_secs(2);

/// What was copied, from which version, and who owned each file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Snapshot {
    from: String,
    at: String,
    files: Vec<SavedFile>,
    /// The migrations of each nightly started on this copy, by version (`<sha256>  <file>`
    /// lines from the build's signed `MIGRATIONS`), to tell whether the next one builds on them.
    #[serde(default)]
    migrations: BTreeMap<String, Vec<String>>,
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

fn write_snapshot(ctx: &Context, snapshot: &Snapshot) -> Result<(), AgentError> {
    let json = serde_json::to_string_pretty(snapshot).map_err(|e| failed(e.to_string()))?;
    write_atomic(&folder(ctx).join("snapshot.json"), &json, 0o600)
        .map_err(|e| failed(format!("can't record the copy: {e}")))
}

/// The copy, if it was taken from a release. A copy taken from a test build that was installed
/// by hand may hold that build's migrations, so it's never put back under a release.
fn release_copy(ctx: &Context) -> Option<Snapshot> {
    read_snapshot(ctx).filter(|s| build_of(&s.from).is_none())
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
/// switching), the copy of the database is no longer needed and goes. `from` is the release
/// the copy was taken from, and `None` when there's no copy a release can go back to.
#[must_use]
pub fn state(ctx: &Context) -> Option<ExperimentState> {
    let current = current_version(ctx);
    let Some(build) = build_of(&current) else {
        if !ctx.updating.load(Ordering::SeqCst) && busy(ctx).is_ok() {
            let _ = remove(&folder(ctx));
        }
        return None;
    };
    let snapshot = release_copy(ctx);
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
    if build_of(&current_version(ctx)).is_some() && release_copy(ctx).is_some() {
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

/// A nightly's migrations, from its `MIGRATIONS` file (checked against the signed sums).
/// `None` if it has none or it doesn't match, and then the nightly starts from the copy.
fn migrations_in(ctx: &Context, sums: &str, tag: &str) -> Option<Vec<String>> {
    let hash = sums.lines().find_map(|line| {
        let mut parts = line.split_whitespace();
        let hash = parts.next()?;
        (parts.next()?.trim_start_matches('*') == "MIGRATIONS").then_some(hash)
    })?;
    let url = format!(
        "{}/{tag}/MIGRATIONS",
        ctx.releases_url.trim_end_matches('/')
    );
    let text = ctx.fetch.text(&url).ok()?;
    if sha256_hex(text.as_bytes()) != hash {
        return None;
    }
    let mut lines: Vec<String> = text
        .lines()
        .map(|l| l.split_whitespace().collect::<Vec<_>>().join("  "))
        .filter(|l| !l.is_empty())
        .collect();
    lines.sort();
    Some(lines)
}

/// Whether a database the `last` migrations ran on suits a build with the `next` ones: every
/// migration that ran is still there, unchanged. Unknown on either side means no.
fn builds_on(last: Option<&Vec<String>>, next: Option<&Vec<String>>) -> bool {
    match (last, next) {
        (Some(last), Some(next)) => last.iter().all(|m| next.contains(m)),
        _ => false,
    }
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
fn take_snapshot(ctx: &Context, from: &str) -> Result<Snapshot, AgentError> {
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
    Ok(Snapshot {
        from: from.into(),
        at: iso((ctx.now)()),
        files,
        migrations: BTreeMap::new(),
    })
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

/// What happens to the panel's database before the updater starts.
enum Data {
    /// A newer nightly on the same footing: the data stays.
    Keep(Snapshot),
    /// Put the copy back.
    Restore(Snapshot),
    /// Take the first copy, from the version running.
    Copy,
}

/// A switch that's checked and unpacked, waiting to stop the panel. It runs after the agent
/// has answered, because the panel is the one waiting for the answer.
struct Switch {
    _lock: Exclusive,
    from: String,
    version: String,
    manual: bool,
    data: Data,
    /// The new build's migrations, if it's a nightly that lists them.
    migrations: Option<Vec<String>>,
}

impl Switch {
    /// Records the switch as running (so the panel's status says so while it waits), answers,
    /// and finishes in the background.
    fn later(self, ctx: &Context) -> Result<Value, AgentError> {
        self.record(ctx, UpdateState::Running, None);
        let to = self.version.clone();
        let bg = ctx.clone();
        let spawned = thread::Builder::new()
            .name("experiment".into())
            .spawn(move || {
                thread::sleep(GRACE);
                let _ = self.finish(&bg);
            });
        if let Err(e) = spawned {
            let why = format!("couldn't start the switch: {e}");
            write_failed(ctx, &to, &why);
            return Err(failed(why));
        }
        Ok(json!({ "started": true }))
    }

    fn record(&self, ctx: &Context, state: UpdateState, reason: Option<String>) {
        let _ = write_record(
            Path::new(&ctx.paths.state),
            &UpdateRecord {
                state,
                from: self.from.clone(),
                to: self.version.clone(),
                reason,
                at: iso((ctx.now)()),
                manual: self.manual,
            },
        );
    }

    /// Stops the panel, copies or puts back the database, and starts the updater, which starts
    /// the panel again. If a step fails the panel is started again and the update record says
    /// why.
    fn finish(self, ctx: &Context) -> Result<(), AgentError> {
        let start = || start_updater(ctx, &self.version, self.manual);
        let result = match &self.data {
            Data::Keep(snapshot) => self
                .note_migrations(ctx, snapshot.clone())
                .and_then(|()| start()),
            Data::Restore(snapshot) => with_panel_stopped(ctx, || {
                restore(ctx, snapshot)?;
                self.note_migrations(ctx, snapshot.clone())?;
                start()
            }),
            Data::Copy => with_panel_stopped(ctx, || {
                let snapshot = take_snapshot(ctx, &self.from)?;
                self.note_migrations(ctx, snapshot)?;
                start()
            }),
        };
        if let Err(e) = &result {
            self.record(ctx, UpdateState::Failed, Some(e.message.clone()));
        }
        result
    }

    /// Writes the copy's record with the new build's migrations (and the running build's, in
    /// case the new one doesn't come up).
    fn note_migrations(&self, ctx: &Context, mut snapshot: Snapshot) -> Result<(), AgentError> {
        snapshot
            .migrations
            .retain(|version, _| *version == self.from);
        if let Some(m) = &self.migrations {
            snapshot.migrations.insert(self.version.clone(), m.clone());
        }
        write_snapshot(ctx, &snapshot)
    }
}

fn write_failed(ctx: &Context, to: &str, why: &str) {
    let _ = write_record(
        Path::new(&ctx.paths.state),
        &UpdateRecord {
            state: UpdateState::Failed,
            from: current_version(ctx),
            to: to.into(),
            reason: Some(why.into()),
            at: iso((ctx.now)()),
            manual: false,
        },
    );
}

/// `update.try`: installs the test build under `tag`, copying the database first or putting
/// the copy back. The tag is already checked against the protocol's pattern. Answers once the
/// build is checked and unpacked; the panel stops shortly after.
///
/// # Errors
/// `conflict` if an update is running, the build is, or it was built before the release it
/// would start from; `failed` if any check fails.
pub fn try_build(tag: &str, ctx: &Context) -> Result<Value, AgentError> {
    prepare_try(tag, ctx)?.later(ctx)
}

fn prepare_try(tag: &str, ctx: &Context) -> Result<Switch, AgentError> {
    let lock = exclusively(ctx)?;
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
    let migrations = is_nightly(tag)
        .then(|| migrations_in(ctx, &sums, tag))
        .flatten();
    unpack_build(ctx, tag, &version, &sums)?;
    // A newer nightly keeps the data only if every migration that ran on it is still there.
    let in_place = |s: &Snapshot| {
        is_nightly(tag)
            && running.as_deref().is_some_and(is_nightly)
            && compare(&version, &current).is_gt()
            && builds_on(s.migrations.get(&current), migrations.as_ref())
    };
    let data = match snapshot {
        Some(s) if in_place(&s) => Data::Keep(s),
        Some(s) => Data::Restore(s),
        None => Data::Copy,
    };
    Ok(Switch {
        _lock: lock,
        from: current,
        version,
        manual: false,
        data,
        migrations,
    })
}

/// `update.leave`: goes back from a test build to a release, putting the database back as it
/// was before the first test build. The release may be older than the test build, but never
/// older than the release that was running before. Answers once the release is ready; the
/// panel stops shortly after.
///
/// # Errors
/// `conflict` if no test build with a copy of the database taken from a release is running,
/// or the version is a test build or too old; `failed` if any check fails.
pub fn leave(version: &str, ctx: &Context) -> Result<Value, AgentError> {
    prepare_leave(version, ctx)?.later(ctx)
}

fn prepare_leave(version: &str, ctx: &Context) -> Result<Switch, AgentError> {
    let lock = exclusively(ctx)?;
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
    if build_of(&snapshot.from).is_some() {
        return Err(conflict(format!(
            "the copy of the database was taken from {}, a test build installed by hand, so it can't go back under a release; install a release with install.sh instead",
            snapshot.from
        )));
    }
    if build_of(version).is_some() {
        return Err(conflict(format!(
            "{version} is a test build; go back to a release"
        )));
    }
    if compare(version, &snapshot.from).is_lt() {
        return Err(conflict(format!(
            "{version} is older than {}, the release that was running before",
            snapshot.from
        )));
    }
    not_running(ctx, version)?;
    if !installed(ctx).iter().any(|v| v == version) {
        fetch_release(ctx, version)?;
    }
    Ok(Switch {
        _lock: lock,
        from: current,
        version: version.into(),
        manual: true,
        data: Data::Restore(snapshot),
        migrations: None,
    })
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

        /// Publishes a nightly with a signed `MIGRATIONS` listing `migrations`.
        fn publish_nightly(&self, tag: &str, version: &str, migrations: &[&str]) {
            use std::fmt::Write as _;
            self.publish(tag, version);
            let mut text = String::new();
            for m in migrations {
                let _ = writeln!(text, "{}  {m}", sha256_hex(m.as_bytes()));
            }
            let sums_key = format!("/{tag}/SHA256SUMS");
            let old = self.web.text.lock().unwrap()[&sums_key].clone();
            let sums = format!("{old}{}  MIGRATIONS\n", sha256_hex(text.as_bytes()));
            let (key, _) = test_key();
            let sig = sign(&key, sums.as_bytes());
            self.web.text.lock().unwrap().extend([
                (format!("/{tag}/SHA256SUMS.sig"), sig),
                (sums_key, sums),
                (format!("/{tag}/MIGRATIONS"), text),
            ]);
        }

        /// Asks for a switch as the panel would, checks nothing was stopped before the answer,
        /// then lets the switch finish.
        fn answered_then(
            &self,
            prepare: impl FnOnce() -> Result<Switch, AgentError>,
        ) -> Result<(), AgentError> {
            let before = self.fake.ran().len();
            let switch = prepare()?;
            assert_eq!(
                self.fake.ran().len(),
                before,
                "ran before answering: {:?}",
                self.fake.ran()
            );
            // As `later` does before answering.
            switch.record(&self.ctx, UpdateState::Running, None);
            switch.finish(&self.ctx)
        }

        fn try_now(&self, tag: &str) -> Result<(), AgentError> {
            self.answered_then(|| prepare_try(tag, &self.ctx))
        }

        fn leave_now(&self, version: &str) -> Result<(), AgentError> {
            self.answered_then(|| prepare_leave(version, &self.ctx))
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
        // Answered before the panel stops, then the copy.
        b.try_now("pr-12").unwrap();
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
        b.publish_nightly(
            "nightly-2026-12-18",
            "0.5.0-nightly.20261218.1",
            &["0030_a.sql"],
        );
        b.try_now("nightly-2026-12-18").unwrap();
        b.switched_to("0.5.0-nightly.20261218.1");
        b.write_db("flytower.db", "nightly data");

        // Every migration that ran is still there: the data stays.
        b.publish_nightly(
            "nightly-2026-12-19",
            "0.5.0-nightly.20261219.1",
            &["0030_a.sql", "0031_b.sql"],
        );
        b.fake.clear();
        b.try_now("nightly-2026-12-19").unwrap();
        assert_eq!(b.db(), "nightly data");
        assert!(b.fake.ran()[0].starts_with("systemd-run "));
        b.switched_to("0.5.0-nightly.20261219.1");

        b.publish("pr-12", "0.5.0-pr.12.3");
        b.write_db("flytower.db-wal", "nightly wal");
        b.fake.clear();
        b.try_now("pr-12").unwrap();
        assert_eq!(b.db(), "release data");
        let data = Path::new(&b.root.paths.panel_data);
        assert!(!data.join("flytower.db-wal").exists());
        b.switched_to("0.5.0-pr.12.3");
        // Still measured from the release that ran first.
        assert_eq!(state(&b.ctx).unwrap().from.as_deref(), Some("0.4.0"));
    }

    #[test]
    fn a_nightly_that_dropped_a_migration_starts_from_the_copy() {
        let b = new_box();
        b.publish_nightly(
            "nightly-2026-12-18",
            "0.5.0-nightly.20261218.1",
            &["0030_a.sql", "0031_b.sql"],
        );
        b.try_now("nightly-2026-12-18").unwrap();
        b.switched_to("0.5.0-nightly.20261218.1");
        b.write_db("flytower.db", "nightly data");
        // 0031 now belongs to another pull request.
        b.publish_nightly(
            "nightly-2026-12-19",
            "0.5.0-nightly.20261219.1",
            &["0030_a.sql", "0031_c.sql"],
        );
        b.fake.clear();
        b.try_now("nightly-2026-12-19").unwrap();
        assert_eq!(b.db(), "release data");
        b.switched_to("0.5.0-nightly.20261219.1");
        b.write_db("flytower.db", "nightly data");
        // A nightly without a list of its migrations starts from the copy too.
        b.publish("nightly-2026-12-20", "0.5.0-nightly.20261220.1");
        b.try_now("nightly-2026-12-20").unwrap();
        assert_eq!(b.db(), "release data");
    }

    #[test]
    fn leaving_puts_the_database_back_and_goes_to_a_release() {
        let b = new_box();
        b.publish("pr-12", "0.5.0-pr.12.3");
        b.try_now("pr-12").unwrap();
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
        b.leave_now("0.4.0").unwrap();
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
        b.try_now("pr-12").unwrap();
        b.switched_to("0.5.0-pr.12.3");
        remove(&folder(&b.ctx)).unwrap();
        let s = state(&b.ctx).unwrap();
        assert_eq!((s.from, s.since), (None, None));
        let err = leave("0.4.0", &b.ctx).unwrap_err();
        assert!(err.message.contains("installed by hand"), "{}", err.message);
        // It can try another build, copying the database it has.
        b.publish("pr-13", "0.5.0-pr.13.1");
        b.try_now("pr-13").unwrap();
        b.switched_to("0.5.0-pr.13.1");
        assert_eq!(
            read_snapshot(&b.ctx).unwrap().from,
            "0.5.0-pr.12.3".to_string()
        );
        // But that copy holds a test build's data, so it never goes back under a release, and
        // ordinary updates aren't held up waiting for it.
        let s = state(&b.ctx).unwrap();
        assert_eq!((s.from, s.since), (None, None));
        let err = leave("0.4.0", &b.ctx).unwrap_err();
        assert_eq!(err.code, ErrorCode::Conflict);
        assert!(
            err.message.contains("test build installed by hand"),
            "{}",
            err.message
        );
        assert!(not_while_trying(&b.ctx).is_ok());
    }

    #[test]
    fn starts_the_panel_again_if_the_copy_fails() {
        let b = new_box();
        b.publish("pr-12", "0.5.0-pr.12.3");
        let data = Path::new(&b.root.paths.panel_data);
        std::fs::create_dir(data.join("flytower.db-wal")).unwrap();
        let err = b.try_now("pr-12").unwrap_err();
        assert!(err.message.contains("can't copy"), "{}", err.message);
        let record = crate::updater::read_record(Path::new(&b.root.paths.state)).unwrap();
        assert_eq!(record.state, UpdateState::Failed);
        assert!(record.reason.unwrap().contains("can't copy"));
        assert_eq!(
            b.fake.ran(),
            [
                "systemctl stop flytower-panel.service",
                "systemctl start flytower-panel.service"
            ]
        );
    }
}
