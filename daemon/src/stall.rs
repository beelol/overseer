//! Nothing waits on the owner silently (AC-337). A harness that stops writing while a command it
//! started sits idle (an editor, a pager, a password prompt, an app it opened), or that printed a
//! prompt with no line end, is waiting for something Overseer cannot see. After a short time the
//! agent shows "Needs you" with what it waits on and what to do; when output comes again the item
//! goes away by itself. `run.release` ends the idle commands so the agent goes on.
//!
//! The watch only reads the process table (`ps`) and the run's own output file. It never types into
//! a harness or a command, and it ends only processes that are still descendants of the run's own
//! harness process.

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

/// How long a run may be quiet while a command it started sits idle, or after a prompt with no
/// line end, before it needs the owner (`OVERSEER_STALL_MS` overrides it, for tests).
pub fn quiet_limit() -> Duration {
    env_ms("OVERSEER_STALL_MS").unwrap_or(Duration::from_secs(120))
}

/// How long a run may be quiet with no command running before it needs the owner: a model may
/// think for minutes, but not for this long without a word (`OVERSEER_STALL_SILENT_MS`).
pub fn silent_limit() -> Duration {
    env_ms("OVERSEER_STALL_SILENT_MS").unwrap_or(Duration::from_secs(20 * 60))
}

fn env_ms(key: &str) -> Option<Duration> {
    std::env::var(key).ok()?.trim().parse::<u64>().ok().filter(|ms| *ms > 0).map(Duration::from_millis)
}

/// The words that end the commands a run waits on (Overseer chat, typed or spoken).
pub const RELEASE: &str = "stop what it waits on";

/// CPU a command may use over half the quiet time and still count as idle (centiseconds).
const IDLE_CPU_CS: u64 = 20;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Proc {
    pub pid: u32,
    pub ppid: u32,
    /// CPU time used so far, in centiseconds.
    pub cpu_cs: u64,
    pub command: String,
}

/// `ps -axo pid=,ppid=,time=,command=` (macOS and Linux both print these columns).
pub fn processes() -> Vec<Proc> {
    let Ok(out) = std::process::Command::new("ps")
        .args(["-axo", "pid=,ppid=,time=,command="])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
    else {
        return Vec::new();
    };
    parse_ps(&String::from_utf8_lossy(&out.stdout))
}

pub fn parse_ps(text: &str) -> Vec<Proc> {
    text.lines()
        .filter_map(|line| {
            let mut it = line.split_whitespace();
            let pid = it.next()?.parse().ok()?;
            let ppid = it.next()?.parse().ok()?;
            let cpu_cs = parse_cpu(it.next()?)?;
            let command = it.collect::<Vec<_>>().join(" ");
            Some(Proc { pid, ppid, cpu_cs, command })
        })
        .collect()
}

/// `[[dd-]hh:]mm:ss[.cc]` as centiseconds.
pub fn parse_cpu(text: &str) -> Option<u64> {
    let (days, rest) = match text.split_once('-') {
        Some((d, r)) => (d.parse::<u64>().ok()?, r),
        None => (0, text),
    };
    let (whole, frac) = match rest.split_once('.') {
        Some((w, f)) => (w, f),
        None => (rest, "0"),
    };
    let mut secs = 0u64;
    for part in whole.split(':') {
        secs = secs * 60 + part.parse::<u64>().ok()?;
    }
    let cs: u64 = format!("{frac:0<2}")[..2].parse().ok()?;
    Some((days * 86_400 + secs) * 100 + cs)
}

/// Every process below `root` (not `root` itself), parents before children.
pub fn descendants(all: &[Proc], root: u32) -> Vec<Proc> {
    let mut out = Vec::new();
    let mut frontier = vec![root];
    while let Some(parent) = frontier.pop() {
        for p in all.iter().filter(|p| p.ppid == parent && p.pid != root) {
            if !out.iter().any(|o: &Proc| o.pid == p.pid) {
                out.push(p.clone());
                frontier.push(p.pid);
            }
        }
    }
    out
}

/// The descendants that have no children of their own: the commands actually waiting.
pub fn leaves(tree: &[Proc]) -> Vec<Proc> {
    tree.iter().filter(|p| !tree.iter().any(|c| c.ppid == p.pid)).cloned().collect()
}

/// What a waiting command is, from its name.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Waits {
    Editor,
    Pager,
    Password,
    App,
    Other,
}

pub fn classify(command: &str) -> Waits {
    let program = command.split_whitespace().next().unwrap_or("");
    let name = program.rsplit('/').next().unwrap_or(program);
    let lower = command.to_ascii_lowercase();
    match name {
        "vi" | "vim" | "nvim" | "nano" | "pico" | "emacs" | "ed" | "mg" | "micro" | "hx" => Waits::Editor,
        "less" | "more" | "most" => Waits::Pager,
        "sudo" | "su" | "passwd" | "ssh" | "ssh-add" | "gpg" | "gpg-agent" | "pinentry" | "pinentry-mac" | "login" => Waits::Password,
        "open" | "osascript" | "simctl" | "Simulator" | "xcodebuild" | "Xcode" | "Safari" | "firefox" => Waits::App,
        _ if lower.contains(".app/contents/macos/") || lower.contains("simctl") || lower.contains("google chrome") => Waits::App,
        _ if name.starts_with("git-credential") || lower.contains("askpass") => Waits::Password,
        _ => Waits::Other,
    }
}

/// A short form of a command for the owner (no arguments past 80 characters).
pub fn short(command: &str) -> String {
    let c = command.trim();
    if c.chars().count() <= 80 { c.to_string() } else { format!("{}…", c.chars().take(79).collect::<String>()) }
}

/// Why the run waits and what to do, for each case.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Stall {
    /// What it waits on, in a few words ("vim .git/COMMIT_EDITMSG").
    pub what: String,
    pub why: String,
    pub next: String,
    /// The idle commands `run.release` may end.
    pub pids: Vec<u32>,
    /// "command", "prompt" or "silent".
    pub cause: &'static str,
}

pub fn idle_commands(idle: &[Proc], quiet: Duration, harness_words: &str) -> Stall {
    let first = idle.first().map(|p| p.command.as_str()).unwrap_or("a command");
    let kind = idle.iter().map(|p| classify(&p.command)).find(|k| *k != Waits::Other).unwrap_or(Waits::Other);
    let mins = minutes(quiet);
    let why = match kind {
        Waits::Editor => format!("{harness_words} has been waiting {mins} on an editor it opened (`{}`), which needs someone to type in it.", short(first)),
        Waits::Pager => format!("{harness_words} has been waiting {mins} on a pager (`{}`), which waits for a key press.", short(first)),
        Waits::Password => format!("{harness_words} has been waiting {mins} on `{}`, which is likely asking for a password or a passphrase.", short(first)),
        Waits::App => format!("{harness_words} has been waiting {mins} on another app or window it opened (`{}`).", short(first)),
        Waits::Other => format!("{harness_words} has been quiet for {mins} while `{}` sits idle; it may be waiting for input.", short(first)),
    };
    let next = match kind {
        Waits::App => format!("Finish what that app or window needs on the Mac, or tell Overseer \"{RELEASE}\" to end that command so the agent goes on without it."),
        Waits::Password => format!("Overseer never types passwords. Run that step yourself in a terminal, or tell Overseer \"{RELEASE}\" to end that command so the agent goes on without it."),
        _ => format!("Tell Overseer \"{RELEASE}\" to end that command so the agent goes on without it, or stop the agent."),
    };
    Stall { what: short(first), why, next, pids: idle.iter().map(|p| p.pid).collect(), cause: "command" }
}

pub fn prompt(text: &str, quiet: Duration, harness_words: &str, answerable: bool) -> Stall {
    let shown = short(&strip_controls(text));
    Stall {
        what: shown.clone(),
        why: format!("{harness_words} printed “{shown}” {} ago and is waiting for an answer on its input.", minutes(quiet)),
        next: if answerable { "Reply in its chat: Overseer types your reply into it.".into() } else { "Overseer cannot type into this harness. Stop the agent, and run that step yourself.".into() },
        pids: Vec::new(),
        cause: "prompt",
    }
}

pub fn silent(quiet: Duration, harness_words: &str) -> Stall {
    Stall {
        what: "no output".into(),
        why: format!("{harness_words} has written nothing for {} and runs no command.", minutes(quiet)),
        next: "It may still be thinking, or it may be stuck. Wait, or stop the agent and send it again.".into(),
        pids: Vec::new(),
        cause: "silent",
    }
}

fn minutes(d: Duration) -> String {
    let s = d.as_secs();
    if s < 90 { format!("{s} s") } else { format!("{} min", (s + 30) / 60) }
}

fn strip_controls(s: &str) -> String {
    let mut out = String::new();
    let mut esc = false;
    for c in s.chars() {
        if esc {
            if c.is_ascii_alphabetic() { esc = false; }
            continue;
        }
        if c == '\u{1b}' { esc = true; continue; }
        if !c.is_control() || c == ' ' { out.push(c); }
    }
    out.trim().to_string()
}

/// The watch's memory for one run (kept in the tail loop's state).
pub struct Watch {
    pub quiet_since: Instant,
    /// CPU of each descendant when the current sample began.
    sample: Option<(Instant, BTreeMap<u32, u64>)>,
    checked: Option<Instant>,
    /// The Needs you item this watch raised (its request id).
    pub raised: Option<String>,
    /// The commands the harness itself reports running, by item id, for a harness that reports
    /// them (Codex's `commandExecution` items). `None` until the watch has seen the process
    /// start or a turn begin, so a command already running is never missed.
    reported: Option<std::collections::BTreeSet<String>>,
    /// Processes already below the harness before its turn began (the tool servers it starts
    /// from its own config): none of them is a command of the turn.
    resident: std::collections::BTreeSet<u32>,
    /// A turn is about to be sent: note the residents first.
    pub note_residents: bool,
}

impl Default for Watch {
    fn default() -> Self {
        Self { quiet_since: Instant::now(), sample: None, checked: None, raised: None,
            reported: None, resident: Default::default(), note_residents: false }
    }
}

impl Watch {
    /// One line from Codex's app server: its own word on which commands run.
    pub fn observe_codex(&mut self, line: &serde_json::Value) {
        let item = &line["params"]["item"];
        match line["method"].as_str() {
            // The process's own start (its answer to `initialize`), or a turn's: every command
            // from here on is reported, so none runs yet.
            None if line["id"] == "ovs-init" && line.get("result").is_some() => self.reported = Some(Default::default()),
            Some("turn/started") if self.reported.is_none() => self.reported = Some(Default::default()),
            Some("turn/completed") => if let Some(set) = &mut self.reported { set.clear(); },
            Some(method @ ("item/started" | "item/completed")) if item["type"] == "commandExecution" => {
                let (Some(set), Some(id)) = (&mut self.reported, item["id"].as_str()) else { return };
                if method == "item/started" { set.insert(id.to_string()); } else { set.remove(id); }
            }
            _ => {}
        }
    }

    /// Notes the processes below the harness before a turn starts.
    pub fn residents(&mut self, tree: &[Proc]) {
        self.resident = tree.iter().map(|p| p.pid).collect();
    }

    /// The processes the run may be waiting on: none while the harness reports no command
    /// running, and never the ones that were there before the turn began (or their children).
    pub fn waitable(&self, tree: Vec<Proc>) -> Vec<Proc> {
        if self.reported.as_ref().is_some_and(|set| set.is_empty()) {
            return Vec::new();
        }
        let mut gone: std::collections::BTreeSet<u32> = std::collections::BTreeSet::new();
        for pid in tree.iter().map(|p| p.pid).filter(|pid| self.resident.contains(pid)) {
            gone.insert(pid);
            gone.extend(descendants(&tree, pid).iter().map(|p| p.pid));
        }
        tree.into_iter().filter(|p| !gone.contains(&p.pid)).collect()
    }

    /// Output came: the run is not stuck.
    pub fn progressed(&mut self) {
        self.quiet_since = Instant::now();
        self.sample = None;
    }

    /// Whether a check is due now (at most every quarter of the quiet limit, and at least a second apart).
    pub fn due(&mut self, limit: Duration) -> bool {
        let quiet = self.quiet_since.elapsed();
        if quiet < limit / 2 { return false; }
        let gap = (limit / 4).max(Duration::from_millis(250)).min(Duration::from_secs(5));
        if self.checked.is_some_and(|c| c.elapsed() < gap) { return false; }
        self.checked = Some(Instant::now());
        true
    }

    /// The idle commands, once they have used almost no CPU over half the quiet limit and the run
    /// has been quiet for the whole limit. Busy commands (a build, a test run) reset the sample.
    pub fn idle(&mut self, tree: &[Proc], limit: Duration) -> Option<Vec<Proc>> {
        let leaves = leaves(tree);
        if leaves.is_empty() {
            self.sample = None;
            return None;
        }
        let now: BTreeMap<u32, u64> = tree.iter().map(|p| (p.pid, p.cpu_cs)).collect();
        match &self.sample {
            Some((at, then)) if now.keys().all(|pid| then.contains_key(pid)) => {
                let used: u64 = now.iter().map(|(pid, cpu)| cpu.saturating_sub(then[pid])).sum();
                if used > IDLE_CPU_CS {
                    self.sample = Some((Instant::now(), now));
                    return None;
                }
                if at.elapsed() >= limit / 2 && self.quiet_since.elapsed() >= limit {
                    return Some(leaves);
                }
                None
            }
            _ => {
                self.sample = Some((Instant::now(), now));
                None
            }
        }
    }
}

/// The harness's name, as the owner reads it.
pub fn harness_words(harness: &str) -> &'static str {
    match harness {
        "claude" => "Claude Code",
        "codex" | "codex-app" => "Codex",
        "opencode" | "opencode-serve" => "OpenCode",
        "gemini" => "Gemini",
        "antigravity" => "Antigravity",
        _ => "The agent",
    }
}

/// The run's harness process, as its supervisor recorded it.
fn harness_pid(dir: &std::path::Path) -> Option<u32> {
    let info: crate::shim::ShimInfo = serde_json::from_slice(&std::fs::read(dir.join("shim.json")).ok()?).ok()?;
    Some(info.child_pid).filter(|pid| *pid > 0)
}

/// A prompt the harness printed with no line end yet (the supervisor's partial files).
fn partial(dir: &std::path::Path) -> Option<String> {
    ["o", "e"].iter().find_map(|s| {
        let bytes = std::fs::read(dir.join(format!("{}{s}", crate::shim::PARTIAL_PREFIX))).ok()?;
        let text = String::from_utf8_lossy(&bytes).trim().to_string();
        (!text.is_empty()).then_some(text)
    })
}

use crate::daemon::Daemon;
use crate::server::ProtoError;
use crate::store::Run;
use anyhow::{anyhow, Result};
use serde_json::{json, Value};

impl Daemon {
    /// Output came from the harness: an item this watch raised goes away by itself.
    pub(crate) fn stall_progressed(&self, run: &Run, watch: &mut Watch) -> Result<()> {
        watch.progressed();
        let Some(request) = watch.raised.take() else { return Ok(()) };
        let cleared = {
            let store = self.store.lock().unwrap();
            let current = store.run(&run.id)?;
            let ours = current.as_ref().and_then(|r| r.attention.as_ref())
                .is_some_and(|a| a["kind"] == "blocked" && a["request_id"] == request.as_str());
            if ours {
                store.set_run_attention(&run.id, None)?;
                if current.is_some_and(|r| r.status == "waiting_for_user") {
                    store.update_run_status(&run.id, "running", None, None)?;
                }
            }
            ours
        };
        if cleared {
            self.emit(Some(&run.task_id), Some(&run.id), "status", "daemon", "inferred",
                json!({"status": "running", "why": "it is working again", "request_id": request}))?;
        }
        Ok(())
    }

    /// Before a turn is sent: the processes already below the harness are not its commands.
    pub(crate) fn stall_note_residents(&self, dir: &std::path::Path, watch: &mut Watch) {
        if std::mem::take(&mut watch.note_residents) {
            watch.residents(&harness_pid(dir).map(|pid| descendants(&processes(), pid)).unwrap_or_default());
        }
    }

    /// Looks at a quiet run now and then; raises "Needs you" once it waits on something.
    pub(crate) fn stall_check(&self, run: &Run, dir: &std::path::Path, watch: &mut Watch) -> Result<()> {
        if run.status != "running" || watch.raised.is_some() {
            // Waiting on the owner already, or not working: the quiet time starts again after.
            if watch.raised.is_none() { watch.progressed(); }
            return Ok(());
        }
        let limit = quiet_limit();
        if !watch.due(limit) || self.run_role(&run.id) == "overseer" {
            return Ok(());
        }
        let quiet = watch.quiet_since.elapsed();
        let words = harness_words(&run.harness);
        let stall = if let Some(text) = partial(dir).filter(|_| quiet >= limit) {
            Some(prompt(&text, quiet, words, run.harness == "generic"))
        } else {
            // A tool server the harness started from its own config (an MCP server) sits idle by
            // design: only a command the harness reports running, or one started in its turn, is
            // something the run can wait on.
            let tree = watch.waitable(harness_pid(dir).map(|pid| descendants(&processes(), pid)).unwrap_or_default());
            if tree.is_empty() {
                (quiet >= silent_limit()).then(|| silent(quiet, words))
            } else {
                watch.idle(&tree, limit).map(|idle| idle_commands(&idle, quiet, words))
            }
        };
        let Some(stall) = stall else { return Ok(()) };
        let request = format!("blocked:{}", uuid::Uuid::new_v4().simple());
        let attention = json!({"kind": "blocked", "request_id": request, "tool": stall.what, "input": {},
            "cause": stall.cause, "why": stall.why, "next": stall.next, "pids": stall.pids,
            "message": format!("{} {}", stall.why, stall.next)});
        {
            let store = self.store.lock().unwrap();
            // Only a run still working, with nothing else waiting on the owner, takes the item.
            let current = store.run(&run.id)?.ok_or_else(|| anyhow!("unknown run {}", run.id))?;
            if current.status != "running" || current.attention.is_some() || current.process_generation != run.process_generation {
                return Ok(());
            }
            store.set_run_attention(&run.id, Some(&attention))?;
            store.update_run_status(&run.id, "waiting_for_user", None, None)?;
        }
        watch.raised = Some(request.clone());
        crate::log(&format!("stall: {} waits ({}): {}", run.id, stall.cause, stall.what));
        self.emit(Some(&run.task_id), Some(&run.id), "output", "daemon", "inferred",
            json!({"role": "system", "text": format!("Needs you: {} {}", stall.why, stall.next), "blocked": request}))?;
        self.emit(Some(&run.task_id), Some(&run.id), "status", "daemon", "inferred",
            json!({"status": "waiting_for_user", "need": "blocked", "why": stall.why, "next": stall.next, "request_id": request, "tool": stall.what}))?;
        Ok(())
    }

    /// Ends the idle commands a run waits on (the owner's "stop what it waits on"), so the agent
    /// goes on. Only processes still below the run's own harness are signalled.
    pub fn release_waiting(&self, run_id: &str) -> Result<Value> {
        let run = self.run(run_id)?;
        let att = run.attention.clone().filter(|a| a["kind"] == "blocked" && run.status == "waiting_for_user")
            .ok_or_else(|| ProtoError::new("not_waiting", "This agent is not waiting on a command"))?;
        let pids: Vec<u32> = att["pids"].as_array().map(|a| a.iter().filter_map(|p| p.as_u64().map(|p| p as u32)).collect()).unwrap_or_default();
        if pids.is_empty() {
            return Err(ProtoError::new("nothing_to_release", format!("It waits on no command Overseer can end. {}", att["next"].as_str().unwrap_or(""))).into());
        }
        let dir = self.store.lock().unwrap().run_process(run_id)?.map(|(dir, _, _)| std::path::PathBuf::from(dir))
            .ok_or_else(|| anyhow!("this agent has no running process"))?;
        let root = harness_pid(&dir).ok_or_else(|| anyhow!("this agent's process is not known"))?;
        let below = move |pid: u32| descendants(&processes(), root).iter().any(|p| p.pid == pid);
        let ended: Vec<u32> = pids.into_iter().filter(|pid| below(*pid)).collect();
        for pid in &ended {
            unsafe { libc::kill(*pid as i32, libc::SIGTERM); }
        }
        let late = ended.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(2));
            for pid in late.into_iter().filter(|pid| below(*pid)) {
                unsafe { libc::kill(pid as i32, libc::SIGKILL); }
            }
        });
        self.emit(Some(&run.task_id), Some(run_id), "output", "daemon", "exact",
            json!({"role": "system", "text": format!("Overseer ended `{}` for you; the agent goes on.", att["tool"].as_str().unwrap_or("the waiting command"))}))?;
        Ok(json!({"released": ended.len(), "what": att["tool"]}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cpu_times_in_every_ps_form() {
        assert_eq!(parse_cpu("0:00.12"), Some(12));
        assert_eq!(parse_cpu("49:50.45"), Some((49 * 60 + 50) * 100 + 45));
        assert_eq!(parse_cpu("1:02:03"), Some(3723 * 100));
        assert_eq!(parse_cpu("2-01:00:00"), Some((2 * 86_400 + 3600) * 100));
        assert_eq!(parse_cpu("0:01.5"), Some(150));
        assert_eq!(parse_cpu("x"), None);
    }

    #[test]
    fn descendants_and_leaves_of_a_harness() {
        let all = parse_ps("  10 1 0:01.00 node claude\n  11 10 0:00.01 /bin/zsh -c git commit\n  12 11 0:00.02 git commit\n  13 12 0:00.00 vim .git/COMMIT_EDITMSG\n  20 1 0:00.00 other\n");
        let tree = descendants(&all, 10);
        assert_eq!(tree.iter().map(|p| p.pid).collect::<Vec<_>>(), vec![11, 12, 13]);
        let idle = leaves(&tree);
        assert_eq!(idle.len(), 1);
        assert_eq!(idle[0].command, "vim .git/COMMIT_EDITMSG");
    }

    #[test]
    fn what_a_waiting_command_is() {
        assert_eq!(classify("vim .git/COMMIT_EDITMSG"), Waits::Editor);
        assert_eq!(classify("/usr/bin/less -R"), Waits::Pager);
        assert_eq!(classify("sudo make install"), Waits::Password);
        assert_eq!(classify("git-credential-osxkeychain get"), Waits::Password);
        assert_eq!(classify("open -W -a Simulator"), Waits::App);
        assert_eq!(classify("xcrun simctl boot X"), Waits::App);
        assert_eq!(classify("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"), Waits::App);
        assert_eq!(classify("sleep 600"), Waits::Other);
        let s = idle_commands(&parse_ps("13 12 0:00.00 vim notes.txt"), Duration::from_secs(150), "Claude Code");
        assert!(s.why.contains("editor") && s.why.contains("3 min") && s.pids == vec![13], "{s:?}");
        assert!(prompt("\u{1b}[1mContinue? [y/N] ", Duration::from_secs(5), "It", true).what == "Continue? [y/N]");
    }

    #[test]
    fn idle_only_after_a_quiet_sample_and_never_while_busy() {
        let limit = Duration::from_millis(200);
        let mut w = Watch::default();
        let tree = parse_ps("13 12 0:00.00 read x");
        assert!(w.idle(&tree, limit).is_none(), "the first look only starts a sample");
        std::thread::sleep(Duration::from_millis(220));
        assert!(w.idle(&tree, limit).is_some(), "quiet for the limit, no CPU used");
        let mut busy = Watch::default();
        assert!(busy.idle(&parse_ps("13 12 0:00.00 cargo build"), limit).is_none());
        std::thread::sleep(Duration::from_millis(220));
        assert!(busy.idle(&parse_ps("13 12 0:05.00 cargo build"), limit).is_none(), "a busy command is working");
        assert!(w.idle(&[], limit).is_none());
    }

    /// Lines as Codex 0.165's app server writes them (shapes from a recorded run).
    fn codex(line: &str) -> serde_json::Value { serde_json::from_str(line).unwrap() }

    #[test]
    fn an_idle_mcp_server_codex_started_is_not_a_command_the_run_waits_on() {
        let limit = Duration::from_millis(200);
        // Codex (10) below its supervisor, with the MCP server it started from its config.
        let tree = parse_ps("11 10 0:00.20 /Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node_repl --require-bootstrap x\n12 11 0:00.00 node_repl-helper");
        let mut w = Watch::default();
        w.observe_codex(&codex(r#"{"id":"ovs-init","result":{"userAgent":"x","platformFamily":"unix","platformOs":"macos"}}"#));
        w.observe_codex(&codex(r#"{"method":"mcpServer/startupStatus/updated","params":{"threadId":"t","name":"node_repl","status":"ready","error":null,"failureReason":null}}"#));
        assert!(w.waitable(tree.clone()).is_empty(), "Codex reports no command running");
        w.observe_codex(&codex(r#"{"method":"turn/started","params":{"threadId":"t","turn":{"id":"u","items":[],"status":"inProgress","error":null}}}"#));
        assert!(w.waitable(tree.clone()).is_empty(), "a turn that runs no command");
        assert!(w.idle(&w.waitable(tree.clone()), limit).is_none());
        std::thread::sleep(Duration::from_millis(220));
        assert!(w.idle(&w.waitable(tree.clone()), limit).is_none(), "never a stall from the MCP server alone");

        // Codex reports a command: the MCP server, there before the turn, is still not it.
        w.residents(&tree);
        w.observe_codex(&codex(r#"{"method":"item/started","params":{"threadId":"t","turnId":"u","item":{"type":"commandExecution","id":"call_1","command":"/bin/zsh -lc 'git commit'","cwd":"/w","commandActions":[],"status":"inProgress"}}}"#));
        let mut with_command = tree.clone();
        with_command.extend(parse_ps("13 11 0:00.00 vim .git/COMMIT_EDITMSG\n20 10 0:00.00 /bin/zsh -lc git commit\n21 20 0:00.00 vim .git/COMMIT_EDITMSG"));
        let waitable = w.waitable(with_command);
        assert_eq!(waitable.iter().map(|p| p.pid).collect::<Vec<_>>(), vec![20, 21],
            "only the command's own processes, not the MCP server or its children");
        assert!(w.idle(&waitable, limit).is_none());
        std::thread::sleep(Duration::from_millis(220));
        let idle = w.idle(&waitable, limit).expect("an editor the reported command opened still needs the owner");
        assert_eq!(idle_commands(&idle, limit, "Codex").what, "vim .git/COMMIT_EDITMSG");

        w.observe_codex(&codex(r#"{"method":"item/completed","params":{"threadId":"t","turnId":"u","item":{"type":"commandExecution","id":"call_1","command":"git commit","cwd":"/w","commandActions":[],"status":"completed","exitCode":0}}}"#));
        assert!(w.waitable(tree.clone()).is_empty(), "the command ended");

        // A harness that does not report its commands (or a run reattached mid-turn) keeps the
        // process tree as its only evidence.
        assert_eq!(Watch::default().waitable(tree.clone()).len(), 2);
    }
}
