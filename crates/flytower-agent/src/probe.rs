//! flytower-probe's reports (#421). The probe runs inside a server, with the server's rights,
//! so everything it says is untrusted: each line is parsed into these types, checked, and only
//! the checked copy is passed on, the way console output is.

use std::collections::BTreeSet;
use std::io::{self, Read};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::envelope::{AgentError, End, EndReason, ErrorCode};
use crate::handlers::Context;
use crate::handlers::files::{mkdir, remove};
use crate::handlers::server::{run, user_name};
use crate::stream::{Sink, Stream};
use crate::units::probe_socket;

/// The longest line the probe may send; it sends far less.
pub const MAX_LINE: usize = 16 * 1024;
const MAX_WORLDS: usize = 64;
const MAX_HOOKS: usize = 8;

/// One window's tick figures, in milliseconds, with ticks per second.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Window {
    pub ticks: u64,
    pub tps: f64,
    pub mean: f64,
    pub min: f64,
    pub median: f64,
    pub p95: f64,
    pub p99: f64,
    pub max: f64,
}

impl Window {
    fn ok(&self) -> bool {
        [
            self.tps,
            self.mean,
            self.min,
            self.median,
            self.p95,
            self.p99,
            self.max,
        ]
        .iter()
        .all(|v| v.is_finite() && *v >= 0.0 && *v < 1e9)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Windows {
    #[serde(rename = "10s")]
    pub s10: Window,
    #[serde(rename = "1m")]
    pub m1: Window,
    #[serde(rename = "5m")]
    pub m5: Window,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct World {
    pub name: String,
    #[serde(rename = "1m")]
    pub m1: Window,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Heap {
    pub used_mb: u64,
    pub max_mb: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Gc {
    pub pauses: u64,
    pub pause_ms: f64,
}

/// What the probe sends: a summary every ten seconds, and each slow tick.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub enum Message {
    Summary(Box<Summary>),
    #[serde(rename_all = "camelCase")]
    Spike {
        /// How long the tick took.
        ms: f64,
        /// How much of that was garbage collection pauses.
        gc_ms: f64,
        /// How long ago it ended, in milliseconds.
        ago: u64,
        /// The world whose own tick took longest within it, if any ticked.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        world: Option<String>,
        /// How long that world's tick took.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        world_ms: Option<f64>,
    },
}

/// Every ten seconds: tick figures over three windows, each world's over a minute, the heap,
/// and the collections since the last summary.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Summary {
    pub probe: String,
    pub uptime: u64,
    /// Each hook and whether it's in place (`ok`), not yet (`waiting`), or why not.
    pub hooks: std::collections::BTreeMap<String, String>,
    pub windows: Windows,
    pub worlds: Vec<World>,
    pub heap: Heap,
    pub gc: Gc,
}

fn short(s: &str, max: usize) -> bool {
    s.chars().count() <= max && !s.chars().any(char::is_control)
}

fn number(v: f64) -> bool {
    v.is_finite() && (0.0..1e9).contains(&v)
}

impl Message {
    fn ok(&self) -> bool {
        match self {
            Self::Summary(summary) => {
                let Summary {
                    probe,
                    hooks,
                    windows,
                    worlds,
                    gc,
                    ..
                } = summary.as_ref();
                short(probe, 40)
                    && hooks.len() <= MAX_HOOKS
                    && hooks.iter().all(|(k, v)| short(k, 20) && short(v, 200))
                    && windows.s10.ok()
                    && windows.m1.ok()
                    && windows.m5.ok()
                    && worlds.len() <= MAX_WORLDS
                    && worlds.iter().all(|w| short(&w.name, 100) && w.m1.ok())
                    && number(gc.pause_ms)
            }
            Self::Spike {
                ms,
                gc_ms,
                world,
                world_ms,
                ..
            } => {
                number(*ms)
                    && number(*gc_ms)
                    && world.as_deref().is_none_or(|w| short(w, 100))
                    && world_ms.is_none_or(number)
            }
        }
    }
}

/// A line from the probe, checked, as the event to pass on; `None` if it isn't one.
#[must_use]
pub fn check(line: &str) -> Option<Value> {
    if line.len() > MAX_LINE {
        return None;
    }
    let message: Message = serde_json::from_str(line).ok()?;
    message
        .ok()
        .then(|| serde_json::to_value(&message).ok())
        .flatten()
}

/// A `probe.follow` event, checked again before it's sent.
///
/// # Errors
/// What's wrong with it.
pub fn check_event(event: &Value) -> Result<(), String> {
    let message: Message = serde_json::from_value(event.clone()).map_err(|e| e.to_string())?;
    if message.ok() {
        Ok(())
    } else {
        Err("not a probe report".into())
    }
}

/// Servers whose probe socket is being listened on, so a second follower can't take it over.
static FOLLOWED: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// Lets go of a server's socket when its stream ends, however it ends.
struct Followed {
    server: String,
    socket: PathBuf,
}

impl Drop for Followed {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.socket);
        FOLLOWED
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&self.server);
    }
}

/// `probe.follow`: listens on the server's probe socket, `<probe dir>/<server>/probe.sock`, in
/// a folder only the server's user (and root) can enter, and passes on each checked report as an
/// event. The probe connects when the server starts and again whenever it loses the agent, so
/// one stream covers every start. The socket is removed when the stream ends.
///
/// # Errors
/// `not_found` for no such server, `conflict` if it's already followed, `failed` if the socket
/// can't be made.
pub fn follow(server: &str, ctx: &Arc<Context>) -> Result<(Value, Stream), AgentError> {
    let env = Path::new(&ctx.paths.config)
        .join("servers")
        .join(format!("{server}.env"));
    if !env.exists() {
        return Err(AgentError::new(
            ErrorCode::NotFound,
            format!("no server called {server}"),
        ));
    }
    if !FOLLOWED
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .insert(server.to_string())
    {
        return Err(AgentError::new(
            ErrorCode::Conflict,
            format!("{server}'s probe is already followed"),
        ));
    }
    let socket = probe_socket(&ctx.paths, server);
    let followed = Followed {
        server: server.to_string(),
        socket: socket.clone(),
    };
    let listener = listen(server, &socket, ctx)?;
    let stream: Stream = Box::new(move |sink| {
        let _followed = followed;
        loop {
            match listener.accept() {
                Ok((conn, _)) => {
                    if !read_reports(conn, sink) {
                        break;
                    }
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    if sink.wait(Duration::from_millis(500)) {
                        break;
                    }
                }
                Err(_) => {
                    if sink.wait(Duration::from_secs(1)) {
                        break;
                    }
                }
            }
        }
        End::new(EndReason::Cancelled)
    });
    Ok((json!({}), stream))
}

fn failed(what: &str, path: &Path, e: &io::Error) -> AgentError {
    AgentError::new(
        ErrorCode::Failed,
        format!("can't {what} {}: {e}", path.display()),
    )
}

/// Makes the server's folder (root's, its group the server's, 0750) and a fresh socket in it
/// that the server's user can connect to.
fn listen(server: &str, socket: &Path, ctx: &Context) -> Result<UnixListener, AgentError> {
    let dir = socket.parent().unwrap_or_else(|| Path::new("/"));
    let base = dir.parent().unwrap_or_else(|| Path::new("/"));
    mkdir(base, 0o755)?;
    // Whatever is there was ours, or is in the way: start clean.
    remove(dir)?;
    mkdir(dir, 0o750)?;
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o750))
        .map_err(|e| failed("set permissions on", dir, &e))?;
    let owner = format!("root:{}", user_name(server));
    let dir_str = dir.to_string_lossy();
    run(ctx, "chown", &[&owner, &dir_str])?;
    let listener = UnixListener::bind(socket).map_err(|e| failed("listen on", socket, &e))?;
    std::fs::set_permissions(socket, std::fs::Permissions::from_mode(0o660))
        .map_err(|e| failed("set permissions on", socket, &e))?;
    run(ctx, "chown", &[&owner, &socket.to_string_lossy()])?;
    listener
        .set_nonblocking(true)
        .map_err(|e| failed("listen on", socket, &e))?;
    Ok(listener)
}

/// Reads one connection's reports until it closes or sends something too long. Returns false
/// once the stream has stopped.
fn read_reports(mut conn: UnixStream, sink: &Sink) -> bool {
    if conn.set_nonblocking(false).is_err()
        || conn
            .set_read_timeout(Some(Duration::from_millis(500)))
            .is_err()
    {
        return !sink.stopped();
    }
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        if sink.stopped() {
            return false;
        }
        match conn.read(&mut chunk) {
            Ok(0) => return true,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                ) =>
            {
                continue;
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => return true,
        }
        while let Some(end) = buf.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = buf.drain(..=end).collect();
            let Ok(text) = std::str::from_utf8(&line[..line.len() - 1]) else {
                continue;
            };
            if let Some(event) = check(text)
                && !sink.send(event)
            {
                return false;
            }
        }
        if buf.len() > MAX_LINE {
            // Not a probe, or a broken one: hang up; it may connect again.
            return true;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: &str = r#"{"ticks":200,"tps":20,"mean":0.45,"min":0.21,"median":0.37,"p95":0.66,"p99":1.63,"max":9.43}"#;

    fn summary(worlds: &str) -> String {
        format!(
            r#"{{"type":"summary","probe":"1.0.0","uptime":30,"hooks":{{"server":"ok","world":"ok","gc":"ok"}},"windows":{{"10s":{W},"1m":{W},"5m":{W}}},"worlds":{worlds},"heap":{{"usedMb":325,"maxMb":2048}},"gc":{{"pauses":3,"pauseMs":75}}}}"#
        )
    }

    #[test]
    fn passes_on_what_the_probe_sends() {
        let line = summary(&format!(r#"[{{"name":"minecraft:overworld","1m":{W}}}]"#));
        let event = check(&line).unwrap();
        assert_eq!(event["type"], "summary");
        assert_eq!(event["windows"]["1m"]["tps"], 20.0);
        assert_eq!(event["worlds"][0]["name"], "minecraft:overworld");
        let spike = check(r#"{"type":"spike","ms":250,"gcMs":200,"ago":4950}"#).unwrap();
        assert_eq!(spike["gcMs"], 200.0);
        assert!(spike.get("world").is_none());
        let spike = check(
            r#"{"type":"spike","ms":900,"gcMs":0,"ago":10,"world":"minecraft:the_nether","worldMs":850}"#,
        )
        .unwrap();
        assert_eq!(spike["world"], "minecraft:the_nether");
        assert_eq!(spike["worldMs"], 850.0);
    }

    #[test]
    fn refuses_anything_else() {
        for bad in [
            String::new(),
            "not json".into(),
            r#"{"type":"hello"}"#.into(),
            r#"{"type":"spike","ms":-1,"gcMs":0,"ago":0}"#.into(),
            r#"{"type":"spike","ms":1,"gcMs":0,"ago":0,"extra":1}"#.into(),
            r#"{"type":"spike","ms":1,"gcMs":0,"ago":0,"world":"a\nb","worldMs":1}"#.into(),
            r#"{"type":"spike","ms":1,"gcMs":0,"ago":0,"world":"w","worldMs":-1}"#.into(),
            summary(&format!(r#"[{{"name":"{}","1m":{W}}}]"#, "x".repeat(101))),
            summary(&format!(r#"[{{"name":"a\nb","1m":{W}}}]"#)),
            summary(&format!(
                "[{}]",
                vec![format!(r#"{{"name":"w","1m":{W}}}"#); 65].join(",")
            )),
            summary("[]").replace(r#""tps":20"#, r#""tps":1e300"#),
            format!("{}{}", summary("[]"), " ".repeat(MAX_LINE)),
        ] {
            assert!(check(&bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn follows_the_probe_across_restarts_and_cleans_up() {
        use crate::handlers::testing::{Fake, TempRoot};
        use crate::stream::Outbox;
        use std::io::Write;
        use std::time::Instant;

        let root = TempRoot::new("probe-follow");
        let fake = Fake::default();
        let ctx = Arc::new(fake.context(&root.paths));
        assert_eq!(
            follow("survival", &ctx).err().unwrap().code,
            ErrorCode::NotFound
        );
        let env = Path::new(&root.paths.config).join("servers");
        std::fs::create_dir_all(&env).unwrap();
        std::fs::write(env.join("survival.env"), "").unwrap();

        let (_, stream) = follow("survival", &ctx).unwrap();
        assert_eq!(
            follow("survival", &ctx).err().unwrap().code,
            ErrorCode::Conflict
        );
        let socket = probe_socket(&root.paths, "survival");
        let mode = std::fs::metadata(socket.parent().unwrap())
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o750);
        assert!(
            fake.ran()
                .iter()
                .any(|c| c.starts_with("chown root:mc-survival "))
        );

        let out = Outbox::new();
        let sink = out.open("p", "probe.follow");
        let handle = std::thread::spawn(move || stream(&sink));
        let spike = r#"{"type":"spike","ms":250,"gcMs":200,"ago":4950}"#;
        for _ in 0..2 {
            // Each start of the server connects again.
            let mut conn = UnixStream::connect(&socket).unwrap();
            writeln!(conn, "rubbish").unwrap();
            writeln!(conn, "{spike}").unwrap();
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut got: Vec<Value> = Vec::new();
        while got.len() < 2 {
            assert!(Instant::now() < deadline, "got {got:?}");
            got.extend(
                out.ready_now()
                    .lines()
                    .map(|l| serde_json::from_str::<Value>(l).unwrap()),
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(got[0]["event"]["type"], "spike");
        assert_eq!(got[1]["event"]["gcMs"], 200.0);

        out.cancel("p");
        assert_eq!(handle.join().unwrap().reason, EndReason::Cancelled);
        assert!(!socket.exists());
        // Free to follow again.
        drop(follow("survival", &ctx).unwrap());
    }
}
