//! `journal.tail`: the last lines Flytower's own services wrote to the systemd journal, for
//! a bug report's diagnostics (#409). Only the panel's and the agent's units, never a
//! server's or anything else on the machine, and the panel scrubs them before anyone sees
//! them.

use serde_json::{Value, json};

use crate::entry_points::AGENT_UNIT;
use crate::envelope::{AgentError, ErrorCode};
use crate::handlers::Context;

/// The panel's unit, as the installer writes it.
const PANEL_UNIT: &str = "flytower-panel.service";

/// A line longer than this is cut, so one huge line can't fill the answer.
const MAX_LINE: usize = 2000;

/// `journal.tail`.
///
/// # Errors
/// When journalctl isn't there or fails.
pub fn tail(lines: i64, ctx: &Context) -> Result<Value, AgentError> {
    let n = lines.clamp(1, 500).to_string();
    let r = ctx.exec.run(
        "journalctl",
        &[
            "--unit",
            PANEL_UNIT,
            "--unit",
            AGENT_UNIT,
            "--lines",
            &n,
            "--no-pager",
            "--quiet",
            "--output",
            "short-iso",
        ],
    );
    if r.code == 127 {
        return Err(AgentError::new(
            ErrorCode::NotFound,
            "journalctl isn't on this machine",
        ));
    }
    if r.code != 0 {
        let why = r.stderr.trim();
        return Err(AgentError::new(
            ErrorCode::Failed,
            format!(
                "couldn't read the journal: {}",
                if why.is_empty() {
                    r.code.to_string()
                } else {
                    why.to_string()
                }
            ),
        ));
    }
    let all: Vec<String> = r
        .stdout
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(cut)
        .collect();
    let keep = usize::try_from(lines.clamp(1, 500)).unwrap_or(500);
    let from = all.len().saturating_sub(keep);
    Ok(json!({ "lines": &all[from..] }))
}

fn cut(line: &str) -> String {
    if line.len() <= MAX_LINE {
        return line.to_string();
    }
    let mut end = MAX_LINE;
    while !line.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &line[..end])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::exec::ExecResult;
    use crate::handlers::testing::{Fake, TempRoot};
    use crate::verbs::{Params, check_result};

    fn answering(stdout: &str) -> Fake {
        Fake::new(vec![(
            "journalctl",
            ExecResult {
                code: 0,
                stdout: stdout.into(),
                stderr: String::new(),
            },
        )])
    }

    #[test]
    fn reads_only_flytowers_own_units() {
        let root = TempRoot::new("journal-units");
        let fake = answering("a\nb\n");
        let out = tail(100, &fake.context(&root.paths)).unwrap();
        assert_eq!(out, json!({ "lines": ["a", "b"] }));
        assert_eq!(
            fake.ran(),
            vec![
                "journalctl --unit flytower-panel.service --unit flytower-agent.service --lines 100 --no-pager --quiet --output short-iso"
            ]
        );
        check_result("journal.tail", &out).unwrap();
    }

    #[test]
    fn keeps_the_newest_lines_and_cuts_long_ones() {
        let root = TempRoot::new("journal-cut");
        let long = "é".repeat(MAX_LINE);
        let fake = answering(&format!("old\n\nnew\n{long}\n"));
        let out = tail(2, &fake.context(&root.paths)).unwrap();
        let lines = out["lines"].as_array().unwrap();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0], "new");
        let cut = lines[1].as_str().unwrap();
        assert!(cut.ends_with('…') && cut.len() <= MAX_LINE + '…'.len_utf8());
    }

    #[test]
    fn says_when_journalctl_is_missing_or_fails() {
        let root = TempRoot::new("journal-missing");
        let none = Fake::new(vec![(
            "journalctl",
            ExecResult {
                code: 127,
                ..Default::default()
            },
        )]);
        assert_eq!(
            tail(10, &none.context(&root.paths)).unwrap_err().code,
            ErrorCode::NotFound
        );
        let broken = Fake::new(vec![(
            "journalctl",
            ExecResult {
                code: 1,
                stdout: String::new(),
                stderr: "No journal files were found.".into(),
            },
        )]);
        let err = tail(10, &broken.context(&root.paths)).unwrap_err();
        assert!(err.message.contains("No journal files"), "{}", err.message);
    }

    #[test]
    fn checks_its_params_and_result() {
        assert!(matches!(
            Params::parse("journal.tail", &json!({ "lines": 100 })),
            Ok(Some(Params::JournalTail(_)))
        ));
        assert!(Params::parse("journal.tail", &json!({ "lines": 0 })).is_err());
        assert!(Params::parse("journal.tail", &json!({ "lines": 501 })).is_err());
        assert!(Params::parse("journal.tail", &json!({ "lines": 5, "unit": "ssh" })).is_err());
        let many: Vec<String> = (0..501).map(|n| n.to_string()).collect();
        assert!(check_result("journal.tail", &json!({ "lines": many })).is_err());
    }
}
