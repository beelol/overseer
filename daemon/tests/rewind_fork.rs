//! Rewind and Fork (standalone audit G4), against the real daemon binary, real Git and the
//! synthetic Claude Code fixture's `history` mode (a session that remembers; no paid turns).
//! Every turn starts with a checkpoint that changes nothing in the agent's checkout; Rewind puts
//! the exact files back (deleted and new ones too) and resumes Claude's own session from just
//! before the message; Fork makes an independent worktree and session; in the owner's own
//! checkout the files are left alone.
mod common;
use common::*;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

struct Fixture {
    _dir: tempfile::TempDir,
    repo: PathBuf,
    sessions: PathBuf,
    d: Daemon,
}

fn fixture() -> Fixture {
    let dir = tmp();
    let repo = repo(&dir.path().join("repo"));
    let sessions = dir.path().join("sessions");
    let fixture = repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let d = Daemon::start(&[
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE", "history"),
        ("CLAUDE_FIXTURE_SESSIONS_DIR", sessions.to_str().unwrap()),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "CLAUDE_FIXTURE_MODE,CLAUDE_FIXTURE_SESSIONS_DIR",
        ),
    ]);
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    Fixture {
        _dir: dir,
        repo,
        sessions,
        d,
    }
}

impl Fixture {
    fn claude(&self, mode: &str, title: &str, prompt: &str) -> Value {
        let created = self.d.call("task.create", json!({"repo": self.repo, "harness": "claude", "workspace_mode": mode, "title": title, "prompt": prompt}));
        self.d.wait_done(&run_id(&created), 30);
        created
    }
    fn say(&self, run: &str, prompt: &str) {
        self.d
            .call("run.follow_up", json!({"run_id": run, "prompt": prompt}));
        // The new turn has started before its run can read finished again.
        let turns = || {
            self.d
                .call("run.turns", json!({"run_id": run}))
                .as_array()
                .unwrap()
                .clone()
        };
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        while turns()
            .last()
            .map(|t| t["prompt"] != prompt || t["ended_ms"].is_null())
            .unwrap_or(true)
        {
            assert!(
                std::time::Instant::now() < deadline,
                "turn {prompt:?} did not finish: {:?}",
                turns()
            );
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        self.d.wait_done(run, 30);
    }
    /// Every launch of the fixture, in order: its arguments and what its session remembered.
    fn trace(&self) -> Vec<Value> {
        std::fs::read_to_string(self.sessions.join("trace.jsonl"))
            .unwrap_or_default()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect()
    }
    fn turns(&self, run: &str) -> Vec<Value> {
        self.d
            .call("run.turns", json!({"run_id": run}))
            .as_array()
            .unwrap()
            .clone()
    }
}

fn read(dir: &Path, file: &str) -> Option<String> {
    std::fs::read_to_string(dir.join(file)).ok()
}

fn args(trace: &Value) -> Vec<String> {
    trace["argv"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a.as_str().unwrap().to_string())
        .collect()
}

fn after<'a>(argv: &'a [String], flag: &str) -> Option<&'a str> {
    argv.iter()
        .position(|a| a == flag)
        .and_then(|i| argv.get(i + 1))
        .map(String::as_str)
}

const ONE: &str = "write a.txt one\nwrite keep.txt kept";
const TWO: &str = "write a.txt two\nwrite new.txt new\ndelete b.txt";

/// The checkpoint each turn starts with is taken through a private index: the agent's branch,
/// HEAD, index, files and untracked files are exactly as they were, and the checkpoint holds the
/// untracked files but not the ignored ones.
#[test]
fn g4_a_turns_checkpoint_changes_nothing_in_the_agents_checkout() {
    let f = fixture();
    let created = f.d.generic(&f.repo, "worktree", "/bin/sh", &["-c", "true"]);
    let run = run_id(&created);
    f.d.wait_done(&run, 20);
    let ws = ws_path(&f.d, &created);
    std::fs::write(ws.join("a.txt"), "edited, not staged\n").unwrap();
    std::fs::write(ws.join("b.txt"), "staged\n").unwrap();
    git(&ws, &["add", "b.txt"]);
    std::fs::write(ws.join("untracked.txt"), "untracked\n").unwrap();
    std::fs::write(ws.join("debug.log"), "ignored\n").unwrap();
    let branch = git(&ws, &["rev-parse", "--abbrev-ref", "HEAD"]);
    let before = fingerprint(&ws);
    let index_before = git(&ws, &["ls-files", "--stage"]);
    f.d.call("run.follow_up", json!({"run_id": run, "prompt": ""}));
    f.d.wait_done(&run, 20);
    assert_eq!(
        fingerprint(&ws),
        before,
        "files, status, index, stash and HEAD are unchanged"
    );
    assert_eq!(git(&ws, &["ls-files", "--stage"]), index_before);
    assert_eq!(git(&ws, &["rev-parse", "--abbrev-ref", "HEAD"]), branch);
    let turns = f.turns(&run);
    assert_eq!(turns.len(), 2);
    let snapshot = turns[1]["snapshot_id"]
        .as_str()
        .expect("the second turn has a checkpoint");
    let commit = git(
        &ws,
        &["rev-parse", &format!("refs/overseer/snapshots/{snapshot}")],
    );
    assert_eq!(
        git(&ws, &["show", &format!("{commit}:a.txt")]),
        "edited, not staged"
    );
    assert_eq!(
        git(&ws, &["show", &format!("{commit}:untracked.txt")]),
        "untracked",
        "untracked files are in the checkpoint"
    );
    assert!(
        std::process::Command::new("git")
            .current_dir(&ws)
            .args(["cat-file", "-e", &format!("{commit}:debug.log")])
            .status()
            .unwrap()
            .code()
            != Some(0),
        "ignored files are not"
    );
    let index = git(
        &ws,
        &[
            "rev-parse",
            &format!("refs/overseer/snapshots/{snapshot}-index"),
        ],
    );
    assert_eq!(
        git(&ws, &["show", &format!("{index}:b.txt")]),
        "staged",
        "the index is recorded apart"
    );
    assert_eq!(
        git(&ws, &["show", &format!("{index}:a.txt")]),
        "a",
        "unstaged edits are not in the recorded index"
    );
}

/// Rewind to the second message: the files are exactly as before it (a changed file back, a
/// new file gone, a deleted file back), the message comes back, the next message resumes Claude's
/// own session at the end of the first turn as a new session, and rewinding to the first message
/// starts the conversation again.
#[test]
fn g4_rewind_restores_exact_files_and_resumes_the_session_from_before_the_message() {
    let f = fixture();
    let created = f.claude("worktree", "Rewind me", ONE);
    let run = run_id(&created);
    let ws = ws_path(&f.d, &created);
    f.say(&run, TWO);
    assert_eq!(
        (
            read(&ws, "a.txt").as_deref(),
            read(&ws, "new.txt").as_deref(),
            read(&ws, "b.txt")
        ),
        (Some("two\n"), Some("new\n"), None)
    );
    let first_session = f.trace()[0]["session"].as_str().unwrap().to_string();
    let turns = f.turns(&run);
    let second = turns[1]["id"].as_str().unwrap().to_string();

    let plan =
        f.d.call("run.rewind_plan", json!({"run_id": run, "turn_id": second}));
    assert_eq!(
        (
            plan["n"].as_i64(),
            plan["prompt"].as_str(),
            plan["files_restored"].as_bool(),
            plan["conversation"].as_str()
        ),
        (Some(2), Some(TWO), Some(true), Some("native")),
        "{plan}"
    );
    let mut files: Vec<(String, String)> = plan["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| {
            (
                f["path"].as_str().unwrap().into(),
                f["status"].as_str().unwrap().into(),
            )
        })
        .collect();
    files.sort();
    assert_eq!(
        files,
        vec![
            ("a.txt".into(), "changed".into()),
            ("b.txt".into(), "restored".into()),
            ("new.txt".into(), "removed".into())
        ],
        "the confirmation lists every file that changes"
    );
    assert!(
        plan["conversation_text"]
            .as_str()
            .unwrap()
            .contains("Claude Code resumes its own session"),
        "{plan}"
    );
    assert_eq!(
        read(&ws, "a.txt").as_deref(),
        Some("two\n"),
        "a plan changes nothing"
    );

    let done =
        f.d.call("run.rewind", json!({"run_id": run, "turn_id": second}));
    assert_eq!(
        done["prompt"], TWO,
        "the message comes back for editing: {done}"
    );
    assert_eq!(
        (
            read(&ws, "a.txt").as_deref(),
            read(&ws, "keep.txt").as_deref(),
            read(&ws, "b.txt").as_deref(),
            read(&ws, "new.txt")
        ),
        (Some("one\n"), Some("kept\n"), Some("b\n"), None),
        "the files are exactly as before the second message"
    );
    assert_eq!(
        git(&ws, &["status", "--porcelain"]),
        " M a.txt\n?? keep.txt",
        "the index too: nothing staged"
    );
    let turns = f.turns(&run);
    assert_eq!(turns[1]["status"], "rewound");
    assert!(f.d.events(&run).iter().any(|e| e["kind"] == "rewind"
        && e["payload"]["n"] == 2
        && e["payload"]["files"].as_array().unwrap().len() == 3));
    assert!(
        f.d.run(&run)["native_id"].is_null(),
        "the next message names the session to resume itself"
    );

    f.say(&run, "write c.txt three");
    let resumed = f.trace().last().unwrap().clone();
    let argv = args(&resumed);
    let entry: String = rusqlite::Connection::open(f.d.home.path().join("overseer.sqlite"))
        .unwrap()
        .query_row(
            "SELECT entry FROM turn_entries WHERE turn_id=?1",
            [turns[0]["id"].as_str().unwrap()],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        after(&argv, "--resume"),
        Some(first_session.as_str()),
        "{argv:?}"
    );
    assert_eq!(
        after(&argv, "--resume-session-at"),
        Some(entry.as_str()),
        "at the first turn's last message: {argv:?}"
    );
    assert!(
        argv.iter().any(|a| a == "--fork-session"),
        "as a new session, the original kept: {argv:?}"
    );
    assert_eq!(
        resumed["remembered"],
        json!([ONE]),
        "the conversation is the first turn's, not the rewound one's"
    );
    let new_session = f.d.run(&run)["native_id"].as_str().unwrap().to_string();
    assert_ne!(new_session, first_session);
    // A message after that simply continues the new session.
    f.say(&run, "write d.txt four");
    let next = args(f.trace().last().unwrap());
    assert_eq!(
        (
            after(&next, "--resume"),
            after(&next, "--resume-session-at")
        ),
        (Some(new_session.as_str()), None),
        "{next:?}"
    );
    assert_eq!(
        f.trace().last().unwrap()["remembered"],
        json!([ONE, "write c.txt three"])
    );

    // Rewind to the first message (Rewind last step goes back one; this goes to the start).
    let first = f.turns(&run)[0]["id"].as_str().unwrap().to_string();
    let plan =
        f.d.call("run.rewind_plan", json!({"run_id": run, "turn_id": first}));
    assert_eq!(plan["conversation"], "fresh", "{plan}");
    f.d.call("run.rewind", json!({"run_id": run, "turn_id": first}));
    assert_eq!(
        git(&ws, &["status", "--porcelain"]),
        "",
        "back to the branch as it started"
    );
    assert_eq!(read(&ws, "a.txt").as_deref(), Some("a\n"));
    f.say(&run, "write e.txt five");
    let fresh = f.trace().last().unwrap().clone();
    assert!(
        after(&args(&fresh), "--resume").is_none() && fresh["remembered"] == json!([]),
        "{fresh}"
    );
    // A rewound message cannot be rewound again.
    let err =
        f.d.try_call("run.rewind", json!({"run_id": run, "turn_id": second}))
            .unwrap_err();
    assert!(err.contains("already rewound"), "{err}");
}

/// Rewind last step while the agent works: it is stopped first, a commit it made in that step
/// leaves its branch, and the files are back as the step found them.
#[test]
fn g4_rewind_last_step_stops_a_working_agent_and_undoes_its_commit() {
    let f = fixture();
    let script = "if [ -f step1 ]; then echo two > a.txt; git add a.txt; git -c user.name=A -c user.email=a@x.invalid commit -qm two; sleep 60; else echo one > a.txt; touch step1; fi";
    let created = f.d.generic(&f.repo, "worktree", "/bin/sh", &["-c", script]);
    let run = run_id(&created);
    f.d.wait_done(&run, 20);
    let ws = ws_path(&f.d, &created);
    let head = git(&ws, &["rev-parse", "HEAD"]);
    f.d.call("run.follow_up", json!({"run_id": run, "prompt": ""}));
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    while git(&ws, &["rev-parse", "HEAD"]) == head {
        assert!(
            std::time::Instant::now() < deadline,
            "the second step did not commit"
        );
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    assert_eq!(f.d.run(&run)["status"], "running");
    let plan = f.d.call("run.rewind_plan", json!({"run_id": run}));
    assert_eq!(
        (
            plan["n"].as_i64(),
            plan["active"].as_bool(),
            plan["conversation"].as_str()
        ),
        (Some(2), Some(true), Some("fresh")),
        "{plan}"
    );
    f.d.call("run.rewind", json!({"run_id": run}));
    let status = f.d.run(&run)["status"].as_str().unwrap().to_string();
    assert!(
        !["running", "starting", "queued"].contains(&status.as_str()),
        "stopped: {status}"
    );
    assert_eq!(
        git(&ws, &["rev-parse", "HEAD"]),
        head,
        "the step's commit left the branch"
    );
    assert_eq!(read(&ws, "a.txt").as_deref(), Some("one\n"));
    assert!(
        ws.join("step1").exists(),
        "the untracked file the first step made is still there"
    );
    assert_eq!(
        git(&ws, &["diff", "--cached"]),
        "",
        "the index is the checkpoint's"
    );
    // The queue that Stop paused is open again: the next message is sent, not queued.
    assert_eq!(
        f.d.call("run.queued", json!({"run_id": run}))["paused"],
        false
    );
}

/// Fork from the second message: a new agent "<title> (fork)" in its own worktree with the files as
/// they were before that message, continuing a copy of Claude's session from the end of the first
/// turn; the original agent, its files and its session are untouched. Fork after the last turn
/// continues a copy of the whole session.
#[test]
fn g4_fork_makes_an_independent_worktree_and_session() {
    let f = fixture();
    let created = f.claude("worktree", "Fork me", ONE);
    let run = run_id(&created);
    let ws = ws_path(&f.d, &created);
    f.say(&run, TWO);
    let original = fingerprint(&ws);
    let session = f.d.run(&run)["native_id"].as_str().unwrap().to_string();
    let second = f.turns(&run)[1]["id"].as_str().unwrap().to_string();
    let forked =
        f.d.call("run.fork", json!({"run_id": run, "turn_id": second}));
    let fork = run_id(&forked);
    assert_eq!(forked["run"]["title"], "Fork me (fork)");
    assert_eq!(forked["task"]["title"], "Fork me (fork)");
    assert_eq!(
        (forked["prompt"].as_str(), forked["conversation"].as_str()),
        (Some(TWO), Some("native")),
        "{forked}"
    );
    let fws = PathBuf::from(forked["workspace"]["path"].as_str().unwrap());
    assert_ne!(fws, ws);
    assert_eq!(forked["workspace"]["kind"], "worktree");
    assert_eq!(
        (
            read(&fws, "a.txt").as_deref(),
            read(&fws, "keep.txt").as_deref(),
            read(&fws, "b.txt").as_deref(),
            read(&fws, "new.txt")
        ),
        (Some("one\n"), Some("kept\n"), Some("b\n"), None)
    );
    assert_ne!(
        git(&fws, &["rev-parse", "--abbrev-ref", "HEAD"]),
        git(&ws, &["rev-parse", "--abbrev-ref", "HEAD"]),
        "a branch of its own"
    );
    assert_eq!(fingerprint(&ws), original, "the original is untouched");
    assert_eq!(f.turns(&run).len(), 2);
    // Its chat shows the conversation up to the fork; the source says it was forked.
    let copied: Vec<Value> =
        f.d.events(&fork)
            .into_iter()
            .filter(|e| e["kind"] == "turn_started")
            .collect();
    assert_eq!(copied.len(), 1, "only the first turn: {copied:?}");
    assert_eq!(
        (
            copied[0]["payload"]["turn"]["prompt"].as_str(),
            copied[0]["payload"]["copied"].as_bool()
        ),
        (Some(ONE), Some(true))
    );
    assert!(f
        .d
        .events(&fork)
        .iter()
        .any(|e| e["kind"] == "forked" && e["payload"]["from_run_id"] == run.as_str()));
    assert!(f
        .d
        .events(&run)
        .iter()
        .any(|e| e["kind"] == "fork" && e["payload"]["run_id"] == fork.as_str()));
    let agents = f.d.call("state", json!({}));
    assert!(agents["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["title"] == "Fork me (fork)"));

    f.say(&fork, "write f.txt forked");
    let launched = f.trace().last().unwrap().clone();
    let argv = args(&launched);
    assert_eq!(
        after(&argv, "--resume"),
        Some(f.trace()[0]["session"].as_str().unwrap()),
        "{argv:?}"
    );
    assert!(
        after(&argv, "--resume-session-at").is_some() && argv.iter().any(|a| a == "--fork-session"),
        "{argv:?}"
    );
    assert_eq!(launched["remembered"], json!([ONE]));
    assert_eq!(read(&fws, "f.txt").as_deref(), Some("forked\n"));
    assert!(
        read(&ws, "f.txt").is_none(),
        "the fork works in its own worktree"
    );
    let fork_session = f.d.run(&fork)["native_id"].as_str().unwrap().to_string();
    assert_ne!(fork_session, session);
    // The original continues its own session as before.
    f.say(&run, "write g.txt original");
    let own = args(f.trace().last().unwrap());
    assert_eq!(
        (after(&own, "--resume"), after(&own, "--resume-session-at")),
        (Some(session.as_str()), None),
        "{own:?}"
    );
    assert!(!own.iter().any(|a| a == "--fork-session"));
    assert_eq!(f.trace().last().unwrap()["remembered"], json!([ONE, TWO]));

    // Fork after the last turn: the files as they are, a copy of the whole session.
    let whole = f.d.call("run.fork", json!({"run_id": run}));
    let wws = PathBuf::from(whole["workspace"]["path"].as_str().unwrap());
    assert_eq!(
        (
            read(&wws, "g.txt").as_deref(),
            read(&wws, "new.txt").as_deref(),
            read(&wws, "b.txt")
        ),
        (Some("original\n"), Some("new\n"), None)
    );
    f.say(&run_id(&whole), "write h.txt whole");
    let copy = args(f.trace().last().unwrap());
    assert_eq!(
        (
            after(&copy, "--resume"),
            after(&copy, "--resume-session-at")
        ),
        (Some(session.as_str()), None),
        "{copy:?}"
    );
    assert!(copy.iter().any(|a| a == "--fork-session"));
    assert_eq!(
        f.trace().last().unwrap()["remembered"],
        json!([ONE, TWO, "write g.txt original"])
    );
    // Rewinding a fork to its own first message goes back to where it was forked.
    let fork_first = f.turns(&fork)[0]["id"].as_str().unwrap().to_string();
    assert_eq!(
        f.d.call(
            "run.rewind_plan",
            json!({"run_id": fork, "turn_id": fork_first})
        )["conversation"],
        "native"
    );
}

/// In the owner's own checkout (Local mode) Rewind leaves the files alone and says why, and still
/// rewinds the conversation; Fork still makes a worktree from the checkpoint, so it never touches
/// the owner's checkout either.
#[test]
fn g4_local_mode_leaves_your_files_alone() {
    let f = fixture();
    let created = f.claude("current", "Local agent", ONE);
    let run = run_id(&created);
    f.say(&run, TWO);
    let mine = fingerprint(&f.repo);
    let second = f.turns(&run)[1]["id"].as_str().unwrap().to_string();
    let plan =
        f.d.call("run.rewind_plan", json!({"run_id": run, "turn_id": second}));
    assert_eq!(
        (
            plan["files_restored"].as_bool(),
            plan["files"].as_array().map(Vec::len)
        ),
        (Some(false), Some(0)),
        "{plan}"
    );
    assert!(
        plan["files_reason"]
            .as_str()
            .unwrap()
            .contains("your own checkout"),
        "{plan}"
    );
    let forked =
        f.d.call("run.fork", json!({"run_id": run, "turn_id": second}));
    let fws = PathBuf::from(forked["workspace"]["path"].as_str().unwrap());
    assert_eq!(
        (
            read(&fws, "a.txt").as_deref(),
            read(&fws, "b.txt").as_deref(),
            read(&fws, "new.txt")
        ),
        (Some("one\n"), Some("b\n"), None)
    );
    assert_eq!(
        fingerprint(&f.repo),
        mine,
        "forking changed nothing in your checkout"
    );
    let done =
        f.d.call("run.rewind", json!({"run_id": run, "turn_id": second}));
    assert_eq!(
        (
            done["files_restored"].as_bool(),
            done["conversation"].as_str()
        ),
        (Some(false), Some("native")),
        "{done}"
    );
    assert_eq!(fingerprint(&f.repo), mine, "your files are as they were");
    f.say(&run, "write z.txt again");
    assert_eq!(
        f.trace().last().unwrap()["remembered"],
        json!([ONE]),
        "the conversation was rewound"
    );
}

/// A Claude turn whose position in the session was never reported: the conversation continues in
/// a new session that is given the conversation so far, beside the owner's message (never in it).
#[test]
fn g4_without_a_recorded_position_a_new_session_gets_the_conversation() {
    let f = fixture();
    let created = f.claude("worktree", "Handed over", ONE);
    let run = run_id(&created);
    f.say(&run, TWO);
    rusqlite::Connection::open(f.d.home.path().join("overseer.sqlite"))
        .unwrap()
        .execute("DELETE FROM turn_entries", [])
        .unwrap();
    let second = f.turns(&run)[1]["id"].as_str().unwrap().to_string();
    let plan =
        f.d.call("run.rewind_plan", json!({"run_id": run, "turn_id": second}));
    assert_eq!(plan["conversation"], "handoff", "{plan}");
    assert!(
        plan["conversation_text"]
            .as_str()
            .unwrap()
            .contains("did not report"),
        "{plan}"
    );
    f.d.call("run.rewind", json!({"run_id": run, "turn_id": second}));
    f.say(&run, "write y.txt later");
    let launched = f.trace().last().unwrap().clone();
    let argv = args(&launched);
    assert!(
        after(&argv, "--resume").is_none(),
        "a new session: {argv:?}"
    );
    assert_eq!(
        launched["prompt"], "write y.txt later",
        "the owner's message is only the owner's"
    );
    let system = after(&argv, "--append-system-prompt").unwrap_or_default();
    assert!(
        system.contains("<conversation>")
            && system.contains("You: write a.txt one")
            && system.contains("Agent: Done.")
            && !system.contains("write a.txt two"),
        "{system}"
    );
}
