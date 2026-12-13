//! Google Antigravity (AGY), run through its own Agent Client Protocol mode: `agy acp`.
//!
//! Section 6 of the Antigravity terms allows running the unmodified harness through its supported
//! interfaces, including a third-party interface over the Agent Client Protocol
//! (docs/harnesses/antigravity-terms.md). Overseer starts the official `agy` binary through
//! `overseerd antigravity-bridge`, the ACP client it shares with Gemini (gemini_bridge.rs). It never
//! reads AGY's sign-in, which AGY keeps in the macOS keychain, and it never uses AGY as a model proxy.
//!
//! AGY keeps one sign-in, in the default keychain of its home folder. This Mac's own sign-in is used
//! as it is. Each account Overseer adds gets a home folder of its own, with its own keychain in it.

use anyhow::{bail, Result};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The program AGY's own installer puts on the Mac (antigravity.google/cli/install.sh).
pub const PROGRAM: &str = "agy";

/// Overseer's permission modes on Antigravity. agy asks Overseer before what its mode does not
/// allow (`session/request_permission`), so every mode is offered; bypass never is.
pub const MODES: &[&str] = &["manual", "acceptEdits", "auto", "plan"];


/// An added account's home folder, where agy finds that account's sign-in and keeps its conversations.
/// Only agy itself gets it as `HOME`: the commands an agent runs get the real one back (`shell`).
pub struct AccountHome {
    dir: PathBuf,
    real: PathBuf,
}

impl AccountHome {
    /// `profile` is the account's folder in Overseer's data folder; `real` the person's home folder.
    pub fn new(profile: &Path, real: &Path) -> Self {
        Self { dir: profile.join("antigravity"), real: real.to_path_buf() }
    }

    /// agy's home at `dir` itself: a dev daemon's own login for the built-in account.
    pub fn at(dir: &Path, real: &Path) -> Self {
        Self { dir: dir.to_path_buf(), real: real.to_path_buf() }
    }

    /// The account folder a launch environment names (`env`), if it is an added account's.
    pub fn of_env(env: &BTreeMap<String, String>, real: &str) -> Option<Self> {
        let shell = Path::new(env.get("ZDOTDIR")?);
        Some(Self { dir: shell.parent()?.to_path_buf(), real: real.into() })
    }

    /// The folder with the files a shell reads first.
    fn shell(&self) -> PathBuf {
        self.dir.join("shell")
    }

    fn keychain(&self) -> PathBuf {
        // Not `login.keychain-db`: macOS treats that name as the Mac's own and does not unlock it again.
        self.dir.join("Library/Keychains/antigravity.keychain-db")
    }

    pub fn env(&self) -> BTreeMap<String, String> {
        let shell = self.shell();
        BTreeMap::from([
            ("HOME".into(), self.dir.display().to_string()),
            ("ZDOTDIR".into(), shell.display().to_string()),
            ("BASH_ENV".into(), shell.join("bash").display().to_string()),
        ])
    }

    /// Creates the folder, the shell files that give commands the real home folder back, and the
    /// keychain. Nothing already there is replaced.
    pub fn create(&self) -> Result<()> {
        let shell = self.shell();
        for dir in [&self.dir, &shell, &self.dir.join("Library/Keychains"), &self.dir.join("Library/Preferences")] {
            crate::paths::ensure_private_dir(dir)?;
        }

        let real = self.real.display().to_string().replace('\'', r"'\''");
        let restore = format!("export HOME='{real}'\nunset ZDOTDIR BASH_ENV\n");
        std::fs::write(shell.join("bash"), &restore)?;
        std::fs::write(shell.join(".zshenv"), format!("{restore}[ -r \"$HOME/.zshenv\" ] && . \"$HOME/.zshenv\"\ntrue\n"))?;

        self.unlock()
    }

    /// Opens the account's keychain, which macOS locks at a restart, and creates it the first time.
    /// Its password is empty, so nobody is asked for one: like Codex's and Claude Code's own sign-in
    /// files, it is kept by its folder, which only this user can open.
    pub fn unlock(&self) -> Result<()> {
        if !cfg!(target_os = "macos") {
            return Ok(());
        }
        static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
        let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());

        let keychain = self.keychain().display().to_string();
        if !self.keychain().exists() {
            self.security(&["create-keychain", "-p", "", &keychain])?;
            self.security(&["list-keychains", "-d", "user", "-s", &keychain])?;
            self.security(&["default-keychain", "-d", "user", "-s", &keychain])?;
            self.security(&["set-keychain-settings", &keychain])?; // never locks by itself
        }
        self.security(&["unlock-keychain", "-p", "", &keychain])
    }

    /// Signs this account out: its keychain, which holds only agy's sign-in, is deleted.
    pub fn sign_out(&self) -> Result<()> {
        if cfg!(target_os = "macos") && self.keychain().exists() {
            self.security(&["delete-keychain", &self.keychain().display().to_string()])?;
        }
        Ok(())
    }

    /// macOS's own keychain tool with the account's folder as its home, so the Mac's keychains and
    /// their settings are never touched.
    fn security(&self, args: &[&str]) -> Result<()> {
        let out = Command::new("/usr/bin/security").args(args).env_clear().env("HOME", &self.dir).stdin(Stdio::null()).output()?;
        if !out.status.success() {
            bail!("macOS could not prepare this Antigravity account's keychain ({})", args[0]);
        }
        Ok(())
    }
}

/// Arguments Overseer sets itself, which never come from anywhere else: the protocol, the prompt,
/// the conversation, the mode, and the bypass flag, which Overseer never passes.
pub fn forbidden_arg(arg: &str) -> bool {
    let name = arg.split('=').next().unwrap_or(arg);
    matches!(name,
        "acp" | "--login" | "-p" | "--print" | "--prompt" | "--output-format" | "--input-format"
        | "-c" | "--continue" | "--conversation" | "--mode" | "--dangerously-skip-permissions")
}

/// What agy 1.5.21 says, in the turn's error and on stderr, when Google does not let the signed-in
/// account use Antigravity (recorded: account-refused.jsonl). The rest of it sends the person to a
/// Google page to verify the account, which Overseer never shows or opens.
const NOT_ELIGIBLE: &str = "Eligibility check failed:";

/// What Overseer says instead.
pub const ACCOUNT_REFUSED: &str = "Google does not let this account use Antigravity. Choose another account.";

pub fn account_refused(text: &str) -> bool {
    text.trim_start().trim_start_matches("error: ").starts_with(NOT_ELIGIBLE)
}

/// Whether an Antigravity account is signed in, as agy says over its protocol. It makes no turn.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum SignIn {
    In,
    Out,
    /// It failed for another reason (no connection, a timeout): neither is known from it.
    Unknown,
}

/// What an account offers, as agy answered a new session with no turn (gemini_bridge::run_agy_catalog).
#[derive(Debug, Clone, PartialEq)]
pub struct Probe {
    pub sign_in: SignIn,
    /// The bridge's `catalog` line: agy's models, thought levels and plan for this account.
    pub catalog: Option<Value>,
}

/// The bridge's lines for a catalog request: signed in with agy's catalog, signed out on agy's typed
/// sign-in error (-32000, the bridge's `signin` line), and unknown for anything else.
pub fn probe_of(lines: &str) -> Probe {
    let lines: Vec<Value> = lines.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
    if let Some(catalog) = lines.iter().find(|l| l["b"] == "catalog") {
        return Probe { sign_in: SignIn::In, catalog: Some(catalog.clone()) };
    }
    let sign_in = if lines.iter().any(|l| l["b"] == "signin") { SignIn::Out } else { SignIn::Unknown };
    Probe { sign_in, catalog: None }
}

/// Asks the installed agy through `bridge` (`overseerd`), bounded by `timeout`.
pub fn probe(bridge: &Path, program: &Path, env: &BTreeMap<String, String>, timeout: Duration) -> Probe {
    let unknown = Probe { sign_in: SignIn::Unknown, catalog: None };
    let child = Command::new(bridge).arg("antigravity-bridge").arg(program).arg("--").current_dir(crate::adapters::neutral_dir())
        .env_clear().envs(env).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn();
    let Ok(mut child) = child else { return unknown };
    // The input stays open until the bridge has ended: a closed input would stop it early.
    let mut input = child.stdin.take();
    if let Some(i) = input.as_mut() {
        let _ = std::io::Write::write_all(i, b"{\"op\":\"start\",\"catalog\":true}\n");
    }
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return unknown;
            }
        }
    }
    drop(input);
    // The answer is a few lines, well within a pipe's buffer, so it is read once the bridge has ended.
    let mut text = String::new();
    if let Some(out) = child.stdout.as_mut() {
        let _ = out.take(256 * 1024).read_to_string(&mut text);
    }
    probe_of(&text)
}

pub fn capabilities() -> Value {
    json!({
        "transport": "agy acp (Agent Client Protocol over stdio, through overseerd antigravity-bridge; one process per turn)",
        "launch": "supported", "output": "supported (session/update message chunks and tool calls)",
        "follow_up": "supported (session/resume of the same conversation)", "interrupt": "supported (session/cancel, then SIGINT)", "resume": "supported (session/resume)",
        "approvals": "supported (session/request_permission answered Allow or Deny in Overseer)",
        "file_activity": "supported (edit tool calls with their paths and diffs)", "children": "partial (invoke_subagent tool calls; agy does not send a child's own output)",
        "usage": "supported (each prompt's typed usage; context from usage_update)", "quota": "not reported (agy 1.5.21 types no usage limit or reset)",
        "model": "supported (agy's model option, per turn)", "effort": "supported (agy's thought levels, per turn)",
        "permission_mode": "supported (default, accept-edits, auto when agy offers it, plan; never --dangerously-skip-permissions)", "images": "supported (ACP image blocks)",
        "account_login": "supported (agy acp --login; this Mac's own sign-in, and added accounts each in a home folder and keychain of their own; Overseer never reads them)",
        "verification": "protocol replays of recorded agy 1.5.21 ACP sessions (fixtures/transcripts/antigravity-acp)"
    })
}

/// A run's capability list on an account: `base` (`adapters::capabilities`), with what that account's agy said
/// over its protocol in the no-turn check (`catalog["agent"]`, `initialize`'s `agentCapabilities`):
/// how a conversation continues, pictures, and that agy has no fork, no rewind and no input
/// mid-turn. Without a check yet, each of those says it has not been read.
pub fn session_capabilities(mut c: Value, catalog: Option<&Value>) -> Value {
    let agent = catalog.map(|c| &c["agent"]).filter(|a| a.is_object());
    let Some(agent) = agent else {
        for key in ["resume", "images", "fork", "rewind"] {
            c[key] = json!("not read yet (Overseer reads it from the account's agy when it checks the account)");
        }
        return c;
    };
    let session = &agent["sessionCapabilities"];
    c["resume"] = json!(if session["resume"].is_object() { "supported (session/resume)" }
        else if session["load"].is_object() || agent["loadSession"] == true { "supported (session/load)" }
        else { "not offered by agy (no session/resume or session/load)" });
    c["follow_up"] = json!(if session["resume"].is_object() { "supported (session/resume of the same conversation)" }
        else if session["load"].is_object() || agent["loadSession"] == true { "supported (session/load of the same conversation)" }
        else { "a new conversation each turn (agy offers no session/resume or session/load)" });
    c["images"] = json!(if agent["promptCapabilities"]["image"] == true { "supported (ACP image blocks)" } else { "not offered by agy (promptCapabilities.image is off)" });
    let words = |what: &str| format!("not offered by agy (its sessionCapabilities have no {what}); Overseer's own {what} gives a new Antigravity session the conversation so far");
    c["fork"] = json!(if session["fork"].is_object() { "offered by agy, not used by Overseer yet".to_string() } else { words("fork") });
    c["rewind"] = json!(words("rewind"));
    c
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_added_account_has_its_own_keychain_and_the_macs_own_settings_stay() {
        let own = || {
            let ask = |what: &str| Command::new("/usr/bin/security").args([what, "-d", "user"]).output().unwrap().stdout;
            (ask("list-keychains"), ask("default-keychain"))
        };
        let before = own();
        let dir = tempfile::tempdir().unwrap();
        let account = |name: &str| AccountHome::new(&dir.path().join(name), Path::new("/Users/me"));
        let (one, two) = (account("p-1"), account("p-2"));
        one.create().unwrap();
        two.create().unwrap();

        let keep = |home: &AccountHome, args: &[&str]| Command::new("/usr/bin/security").args(args).env_clear().env("HOME", &home.dir).output().unwrap();
        assert!(keep(&one, &["add-generic-password", "-s", "agy-test", "-a", "me", "-w", "dummy"]).status.success());
        let find = ["find-generic-password", "-s", "agy-test"];
        assert!(keep(&one, &find).status.success());
        assert!(!keep(&two, &find).status.success(), "the other account does not see it");
        assert!(!Command::new("/usr/bin/security").args(find).output().unwrap().status.success(), "nor does the Mac's own sign-in");

        // Locked, as after a restart, it opens again without a password; signed out, it is gone.
        assert!(keep(&one, &["lock-keychain", &one.keychain().display().to_string()]).status.success());
        one.unlock().unwrap();
        assert!(keep(&one, &find).status.success());
        one.sign_out().unwrap();
        one.unlock().unwrap();
        assert!(!keep(&one, &find).status.success());

        two.sign_out().unwrap();
        one.sign_out().unwrap();
        assert!(own() == before, "the Mac's own keychains and settings are as they were");
    }

    #[test]
    fn signed_in_and_out_are_what_agy_says_over_its_protocol_and_nothing_else_is_a_sign_out() {
        // What agy answered a new session (recorded), as the bridge says it.
        let recording = include_str!("../../fixtures/transcripts/antigravity-acp/session.jsonl");
        let opened = recording.lines().map(|l| serde_json::from_str::<Value>(l).unwrap())
            .find(|r| r["dir"] == "in" && r["msg"]["result"]["configOptions"].is_array()).unwrap()["msg"]["result"].clone();
        let catalog = crate::gemini_bridge::catalog_line(&opened);
        let seen = probe_of(&format!("{}\n{catalog}\n", json!({"b": "ready"})));
        assert_eq!(seen.sign_in, SignIn::In);
        assert_eq!(seen.catalog.unwrap()["tier"], "Antigravity Starter Quota");
        let out = r#"{"b":"signin","text":"…","message":"Antigravity needs a sign-in: Authentication required"}"#;
        assert_eq!(probe_of(out).sign_in, SignIn::Out);
        let other = r#"{"b":"error","class":"other","message":"Antigravity did not answer in time"}"#;
        assert_eq!(probe_of(other), Probe { sign_in: SignIn::Unknown, catalog: None });
        assert_eq!(probe_of("").sign_in, SignIn::Unknown);
    }

    #[test]
    fn a_bridge_that_hangs_or_is_missing_leaves_the_sign_in_unknown() {
        let env = BTreeMap::from([("PATH".to_string(), "/usr/bin:/bin".to_string())]);
        let agy = Path::new("/nonexistent/agy");
        assert_eq!(probe(Path::new("/nonexistent/overseerd"), agy, &env, Duration::from_secs(1)).sign_in, SignIn::Unknown);
        let dir = tempfile::tempdir().unwrap();
        let bridge = dir.path().join("overseerd");
        std::fs::write(&bridge, "#!/bin/sh\nexec sleep 30\n").unwrap();
        std::fs::set_permissions(&bridge, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let started = Instant::now();
        assert_eq!(probe(&bridge, agy, &env, Duration::from_millis(200)).sign_in, SignIn::Unknown);
        assert!(started.elapsed() < Duration::from_secs(20));
    }

    #[test]
    fn overseer_modes_agy_honours_are_exactly_the_ones_it_takes() {
        for mode in ["auto", "acceptEdits", "plan", "manual"] {
            assert_eq!(crate::overseer::modes::honours("antigravity", mode), MODES.contains(&mode), "{mode}");
        }
    }

    #[test]
    fn an_added_accounts_commands_get_the_real_home_folder() {
        let dir = tempfile::tempdir().unwrap();
        let home = AccountHome::new(&dir.path().join("p-1"), Path::new("/Users/o'neil"));
        home.create().unwrap();
        let env = home.env();
        assert_eq!(env["HOME"], dir.path().join("p-1/antigravity").display().to_string());
        for shell in ["/bin/zsh", "/bin/bash"].into_iter().filter(|s| Path::new(s).exists()) {
            let out = Command::new(shell).args(["-c", "echo $HOME; echo ${ZDOTDIR:-none}"]).env_clear().envs(&env).output().unwrap();
            assert_eq!(String::from_utf8_lossy(&out.stdout), "/Users/o'neil\nnone\n", "{shell}");
        }
        assert_eq!(AccountHome::of_env(&env, "/Users/o'neil").unwrap().dir, home.dir);
    }

    #[test]
    fn protocol_and_bypass_arguments_never_reach_agy() {
        for arg in ["--dangerously-skip-permissions", "--mode=auto", "-p", "--prompt=x", "--conversation", "-c", "--output-format=json", "acp", "--login"] {
            assert!(forbidden_arg(arg), "{arg}");
        }
        assert!(!forbidden_arg("--add-dir"));
    }

    /// The capability list reads agy's typed `agentCapabilities` from the recorded `initialize`:
    /// resume and pictures as agy said, no fork or rewind of its own, and messages mid-turn queued (AC-374).
    #[test]
    fn the_capability_list_reads_what_agys_session_said() {
        let rows = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures/transcripts/antigravity-acp/session.jsonl")).unwrap();
        let agent = rows.lines().map(|l| serde_json::from_str::<Value>(l).unwrap())
            .find(|r| r["msg"]["result"]["agentCapabilities"].is_object()).unwrap()["msg"]["result"]["agentCapabilities"].clone();
        let c = session_capabilities(crate::adapters::capabilities("antigravity"), Some(&json!({"agent": agent})));
        assert_eq!(c["resume"], "supported (session/resume)");
        assert_eq!(c["images"], "supported (ACP image blocks)");
        assert!(c["fork"].as_str().unwrap().starts_with("not offered by agy"), "{c}");
        assert!(c["rewind"].as_str().unwrap().starts_with("not offered by agy"), "{c}");

        // Another answer gives another list: no resume but load, no pictures.
        let c = session_capabilities(crate::adapters::capabilities("antigravity"), Some(&json!({"agent": {"loadSession": true, "promptCapabilities": {"image": false}, "sessionCapabilities": {}}})));
        assert_eq!(c["resume"], "supported (session/load)");
        assert!(c["images"].as_str().unwrap().starts_with("not offered"));
        assert!(session_capabilities(crate::adapters::capabilities("antigravity"), None)["resume"].as_str().unwrap().starts_with("not read yet"));

        // A message typed mid-turn waits for the turn's end.
        assert!(crate::adapters::capabilities("antigravity")["steer"].as_str().unwrap().contains("queued for after the turn"));
    }

}
