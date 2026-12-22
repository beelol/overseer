//! Permission modes by conversation (AC-230): Overseer sets an agent's permission mode (Ask first,
//! Accept edits, Auto), typed or spoken, and starts agents in a stated mode. The owner decided that Overseer may suggest Auto only in the repositories the owner allows
//! (`overseer.auto_repos`), but always waits for their explicit yes and records its reason.
//!
//! A mode is the run's: it is stored with the run's turn options, so every later turn starts in
//! it, and a Claude turn that is running gets it at once (its `set_permission_mode` control
//! request); other harnesses take it from their next turn.

use crate::daemon::Daemon;
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::sync::Arc;

/// The modes Overseer sets, as the harnesses name them, with the owner's words for them.
pub const MODES: &[(&str, &str)] = &[("manual", "Ask first"), ("acceptEdits", "Accept edits"), ("auto", "Auto")];

/// The meta key holding the repositories where Overseer may suggest Auto.
const AUTO_REPOS: &str = "overseer.auto_repos";

/// A mode from the owner's or the model's words: "Ask first", "accept edits", "acceptEdits",
/// "auto mode", "manual". None for anything else (plan and bypass are not set by conversation).
pub fn normalize(words: &str) -> Option<&'static str> {
    let w: String = words.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect();
    let w = w.strip_suffix("mode").unwrap_or(&w);
    match w {
        "askfirst" | "manual" | "ask" | "default" => Some("manual"),
        "acceptedits" | "accept" | "edits" => Some("acceptEdits"),
        "auto" => Some("auto"),
        _ => None,
    }
}

/// The name a start carries for an agent that must change nothing.
pub const READ_ONLY: &str = "read-only";
pub const READ_ONLY_UNSUPPORTED_CODE: &str = "read_only_unsupported";
pub const READ_ONLY_KEPT_CODE: &str = "read_only_kept";

/// Whether a start's mode asks that the agent change nothing: "read-only", "read only", "plan".
pub fn is_read_only(words: &str) -> bool {
    let w: String = words.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect();
    let w = w.strip_suffix("mode").unwrap_or(&w);
    matches!(w, "readonly" | "plan" | "planonly")
}

/// A read-only start on a harness that has no read-only mode is refused, never run looser.
pub fn require_read_only(harness: &str) -> Result<()> {
    if honours(harness, "plan") { return Ok(()); }
    let tool = crate::handoff::harness_name(harness);
    let refusal = crate::server::ProtoError::new(READ_ONLY_UNSUPPORTED_CODE, format!("{tool} cannot run read-only here; start this agent on Claude Code or Codex"));
    Err(refusal.with_data(json!({"harness": harness})).into())
}

/// Keeps a named mode in an Auto launch as its harness takes it, so every turn starts in it.
pub fn keep_in_auto_launch(harness: &str, named: &str, generic: &mut Value) -> Result<()> {
    let mode = overseer_mode(harness, Some(named));
    match harness {
        "codex-app" => {
            let (approval, sandbox) = codex_app_policy(mode);
            generic["approval"] = json!(approval);
            generic["sandbox"] = json!(sandbox);
        }
        "opencode" if mode == "plan" => {
            generic["approval"] = json!("never");
            generic["sandbox"] = json!("read-only");
        }
        "opencode" if mode == "auto" => {}
        _ => {
            if !honours(harness, mode) {
                bail!("{} does not run in {}", crate::handoff::harness_name(harness), label(mode));
            }
            generic["opts"] = json!({"mode": harness_mode(harness, mode)});
        }
    }
    Ok(())
}

/// The owner's words for a mode.
pub fn label(mode: &str) -> &str {
    if mode == "plan" { return "Plan only"; }
    MODES.iter().find(|(m, _)| *m == mode).map(|(_, l)| *l).unwrap_or(mode)
}

// ------------------------------------------------------------------ one mode on every harness

/// AC-328: a task's permission mode is Overseer's, the same on every harness:
/// "their harnesses must match the flags from overseer. If it's on auto, they should both be auto,
/// same with ask first, same with manual. and we'll default to auto." The default for tasks is the
/// owner's choice in the Overseer chat's select, Auto until changed.
pub const TASK_MODE_KEY: &str = "overseer.task_mode";

/// The mode new tasks start in when none is named: the owner's choice, else Auto.
pub fn task_default(conn: &rusqlite::Connection) -> &'static str {
    saved_task_mode(conn).unwrap_or("auto")
}

pub(super) fn saved_task_mode(conn: &rusqlite::Connection) -> Option<&'static str> {
    let saved: Option<String> = conn.query_row("SELECT value FROM meta WHERE key=?1", [TASK_MODE_KEY], |r| r.get(0)).ok();
    saved.as_deref().and_then(normalize)
}

/// The Overseer mode a harness's own mode name stands for: Ask first (`manual`, Claude Code's
/// `default`), Accept edits, Auto, or Plan (read only). Nothing set means Auto: a task never runs on
/// a harness default Overseer didn't set.
pub fn overseer_mode(harness: &str, raw: Option<&str>) -> &'static str {
    match (harness, raw) {
        (crate::pi::HARNESS, None) => "manual",
        (_, None) => "auto",
        (_, Some("plan" | "read-only")) => "plan",
        ("codex" | "codex-app", Some("workspace-write")) => "auto",
        (_, Some("workspace-write")) => "acceptEdits",
        (_, Some(m)) => normalize(m).unwrap_or("auto"),
    }
}

/// Whether a harness can run in an Overseer mode as that mode means it. Codex's command line
/// (`codex exec`) cannot ask, so it runs Auto or Plan only; Codex's app server asks.
pub fn honours(harness: &str, mode: &str) -> bool {
    let all = matches!(mode, "auto" | "acceptEdits" | "manual" | "plan");
    match harness {
        "claude" | "codex-app" | "opencode-serve" => all,
        // Gemini takes every mode; it has no Auto of its own and runs Auto as Accept edits.
        "gemini" => all,
        "codex" => matches!(mode, "auto" | "plan"),
        // OpenCode's command line takes no permission mode and does not ask: Auto only.
        "opencode" => mode == "auto",
        crate::pi::HARNESS => matches!(mode, "manual" | "plan"),
        // Antigravity asks Overseer over its protocol; Auto runs as Accept edits where agy does not
        // offer its own Auto (gemini_bridge::agy_session_mode).
        "antigravity" => all,
        _ => false,
    }
}

/// The mode as a harness takes it: Claude Code and OpenCode by name, Codex's command line as its
/// sandbox. Codex's app server takes it as its thread policy ([`codex_app_policy`]).
pub fn harness_mode(harness: &str, mode: &str) -> String {
    match (harness, mode) {
        ("codex", "plan") => "read-only".into(),
        ("codex", _) => "workspace-write".into(),
        (_, m) => m.into(),
    }
}

/// Claude Code's `--permission-mode` for an Overseer mode: Ask first is its `default`.
pub fn claude_flag(mode: &str) -> &str {
    if mode == "manual" { "default" } else { mode }
}

/// Codex app server's approval policy and sandbox for an Overseer mode (the closest real
/// settings): Auto never asks in its workspace sandbox; Accept edits edits the workspace without
/// asking and asks before commands it does not trust; Ask first is read only and asks before any
/// write or command that needs more; Plan is read only and never asks.
pub fn codex_app_policy(mode: &str) -> (&'static str, &'static str) {
    match mode {
        "acceptEdits" => ("untrusted", "workspace-write"),
        "manual" => ("on-request", "read-only"),
        "plan" => ("never", "read-only"),
        _ => ("never", "workspace-write"),
    }
}

/// The Overseer mode a Codex app-server thread runs in, from its saved policy.
pub fn codex_app_mode(approval: &str, sandbox: &str) -> &'static str {
    match (approval, sandbox) {
        ("never", "read-only") => "plan",
        (_, "read-only") => "manual",
        ("never", _) => "auto",
        _ => "acceptEdits",
    }
}

fn repo_root(path: &str) -> String {
    crate::git::main_repo(std::path::Path::new(path)).map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|_| path.trim_end_matches('/').to_string())
}

impl Daemon {
    /// `permission.task_mode`: the mode tasks start in when none is named (the select in the
    /// Overseer chat, AC-328). With `mode`, sets it.
    pub fn task_mode(&self, mode: Option<&str>) -> Result<Value> {
        if let Some(words) = mode.filter(|m| !m.is_empty()) {
            let m = normalize(words).ok_or_else(|| anyhow!("{words:?} is not a mode; choose Auto, Accept edits or Ask first"))?;
            self.store.lock().unwrap().conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES(?1, ?2)", rusqlite::params![TASK_MODE_KEY, m])?;
            self.emit(None, None, "task_mode", "user", "exact", json!({"mode": m, "label": label(m)}))?;
        }
        let m = task_default(&self.store.lock().unwrap().conn);
        Ok(json!({"mode": m, "label": label(m), "modes": MODES.iter().rev().map(|(m, l)| json!({"mode": m, "label": l})).collect::<Vec<_>>()}))
    }

    /// A run's Overseer mode now: the one kept with it, else the owner's default (as the task list
    /// shows it). None for a run that has no Overseer mode (a program, a Swarm audit).
    pub fn run_overseer_mode(&self, run_id: &str) -> Option<&'static str> {
        let run = self.run(run_id).ok()?;
        if !matches!(run.harness.as_str(), "claude" | "codex" | "codex-app" | "opencode" | "opencode-serve" | crate::pi::HARNESS) {
            return None;
        }
        let store = self.store.lock().unwrap();
        let launch: Value = store.conn.query_row("SELECT launch FROM runs WHERE id=?1", [run_id], |r| r.get::<_, Option<String>>(0)).ok().flatten().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
        let kept = crate::handoff::mode_in_launch(&run.harness, &launch);
        let default = if run.harness == crate::pi::HARNESS { "manual" } else { task_default(&store.conn) };
        Some(overseer_mode(&run.harness, kept.as_deref().or(Some(default))))
    }

    /// `permission.run_mode`: a run's mode in the owner's words, null for a run that has none.
    pub fn run_mode(&self, run_id: &str) -> Value {
        self.run_overseer_mode(run_id).map(|m| json!({"mode": m, "label": label(m)})).unwrap_or(Value::Null)
    }

    /// `overseer.auto_repos`: the repositories where Overseer may suggest Auto (the owner's,
    /// from the Mac only). With `repos`, sets the list.
    pub fn overseer_auto_repos(&self, repos: Option<&Value>) -> Result<Value> {
        if let Some(list) = repos {
            let list = list.as_array().ok_or_else(|| anyhow!("repos must be a list of repository paths"))?;
            let mut roots: Vec<String> = Vec::new();
            for r in list {
                let p = r.as_str().ok_or_else(|| anyhow!("repos must be a list of repository paths"))?;
                let root = repo_root(p);
                if !roots.contains(&root) {
                    roots.push(root);
                }
            }
            crate::continuity::meta_set(self, AUTO_REPOS, &serde_json::to_string(&roots)?)?;
            return Ok(json!({"repos": roots}));
        }
        Ok(json!({"repos": self.auto_repos()}))
    }

    /// A project that moved keeps the owner's choice of where Overseer may set Auto.
    pub(crate) fn repoint_auto_repositories(&self, gone: &str, live: &str) -> Result<()> {
        let listed = self.auto_repos();
        if !listed.iter().any(|root| root == gone) {
            return Ok(());
        }
        let mut roots: Vec<String> = Vec::new();
        for root in listed {
            let root = if root == gone { live.to_string() } else { root };
            if !roots.contains(&root) {
                roots.push(root);
            }
        }
        crate::continuity::meta_set(self, AUTO_REPOS, &serde_json::to_string(&roots)?)?;
        Ok(())
    }

    fn auto_repos(&self) -> Vec<String> {
        crate::continuity::meta_get(self, AUTO_REPOS).and_then(|j| serde_json::from_str(&j).ok()).unwrap_or_default()
    }

    /// Checks a `mode` action before it is proposed (Overseer's actions are checked by the daemon,
    /// whatever the model claims): a mode the agent's harness takes; Auto set by Overseer itself
    /// only suggested in a repository the owner allows, with a reason and explicit confirmation.
    pub fn check_mode_action(&self, a: &mut Value, owner_asked: bool, cause: &str) -> Result<()> {
        let agent = a["agent"].as_str().unwrap_or("").to_string();
        let run = self.run(&agent)?;
        let words = a["mode"].as_str().or(a["permission_mode"].as_str()).unwrap_or("");
        let mode = normalize(words).ok_or_else(|| anyhow!("{words:?} is not a mode Overseer sets; say Ask first, Accept edits or Auto"))?;
        // A read-only agent stays read-only until the owner asks for edits.
        if !owner_asked && self.run_overseer_mode(&agent) == Some("plan") {
            let refusal = crate::server::ProtoError::new(READ_ONLY_KEPT_CODE, format!("{} is read-only. Only the owner's request lets it edit.", run.title));
            return Err(refusal.with_data(json!({"agent": agent})).into());
        }
        crate::adapters::check_turn_options(&run.harness, None, Some(mode), 0).map_err(|_| anyhow!("{} runs on {}, which does not take {}", run.title, crate::handoff::harness_name(&run.harness), label(mode)))?;
        a["mode"] = json!(mode);
        let repo = self.task(&run.task_id).map(|t| t.repo_root).unwrap_or_default();
        self.check_auto_by_itself(mode, &repo, owner_asked, cause, a)?;
        Ok(())
    }

    /// A start in a stated mode: the mode in the owner's words becomes the harness's, and Auto
    /// chosen by Overseer itself follows the same rule as setting it.
    pub fn check_start_mode(&self, a: &mut Value, owner_asked: bool, cause: &str) -> Result<()> {
        let Some(words) = a["permission_mode"].as_str().filter(|s| !s.is_empty()).map(str::to_string) else { return Ok(()) };
        // Read-only is enforced by the harness's own setting; it never needs the owner's yes.
        if is_read_only(&words) {
            a["permission_mode"] = json!(READ_ONLY);
            return Ok(());
        }
        // Any other harness mode is passed on as it is; the harness checks it.
        let Some(mode) = normalize(&words) else { return Ok(()) };
        a["permission_mode"] = json!(mode);
        let repo = repo_root(a["repo"].as_str().unwrap_or(""));
        self.check_auto_by_itself(mode, &repo, owner_asked, cause, a)
    }

    fn check_auto_by_itself(&self, mode: &str, repo: &str, owner_asked: bool, cause: &str, a: &mut Value) -> Result<()> {
        if mode != "auto" {
            return Ok(());
        }
        // The turn's cause is not proof that the owner requested a permission change.
        // Every Auto transition waits for an explicit yes, including owner/voice turns.
        a["class"] = json!(super::control::CONFIRM);
        if owner_asked {
            return Ok(());
        }
        let allowed = self.auto_repos();
        let name = repo.rsplit('/').next().unwrap_or(repo);
        if !allowed.iter().any(|r| r == repo) {
            bail!("Overseer sets Auto by itself only in the repositories the owner allows, and {name} is not one; this turn was started by {cause}");
        }
        if a["why"].as_str().map(str::trim).unwrap_or("").is_empty() {
            bail!("say why: Overseer setting Auto by itself is recorded with its reason");
        }
        Ok(())
    }

    /// Sets a run's permission mode: stored with its turn options (every later turn starts in it)
    /// and, for a Claude turn that is running, sent to it at once. Recorded on the run with who
    /// set it, what led to it and why.
    pub fn set_agent_mode(self: &Arc<Self>, run_id: &str, mode: &str, detail: Value) -> Result<Value> {
        let run = self.run(run_id)?;
        crate::adapters::check_turn_options(&run.harness, None, Some(mode), 0)?;
        {
            let store = self.store.lock().unwrap();
            let launch: Value = store.conn.query_row("SELECT launch FROM runs WHERE id=?1", [run_id], |r| r.get::<_, Option<String>>(0))?.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Value::Null);
            let mut launch = if launch.is_object() { launch } else { json!({"generic": {}}) };
            // The turn options live in the generic part when there is one (see `start_turn`).
            let generic = if launch.get("generic").is_some() { &mut launch["generic"] } else { &mut launch };
            if !generic["opts"].is_object() {
                generic["opts"] = json!({});
            }
            generic["opts"]["mode"] = json!(mode);
            // The daemon's own answer to the harness's permission requests follows the mode too
            // (Auto set mid conversation kept asking).
            generic["approve"] = json!(mode);
            store.conn.execute("UPDATE runs SET launch=?2 WHERE id=?1", rusqlite::params![run_id, launch.to_string()])?;
        }
        // A Claude turn that is running takes it now; everything else from its next turn.
        let live = run.harness == "claude" && matches!(run.status.as_str(), "running" | "waiting_for_user") && {
            let request = json!({"type": "control_request", "request_id": format!("mode-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]), "request": {"subtype": "set_permission_mode", "mode": mode}});
            self.send_stdin(&run, &format!("{request}\n")).is_ok()
        };
        let mut payload = json!({"action": "mode", "mode": mode, "label": label(mode), "live": live});
        if let Some(obj) = detail.as_object() {
            for (k, v) in obj {
                payload[k] = v.clone();
            }
        }
        self.emit(Some(&run.task_id), Some(run_id), "overseer_action", "overseer", "exact", payload)?;
        let answered = self.answer_covered_permission(run_id);
        Ok(json!({"run_id": run_id, "mode": mode, "label": label(mode), "live": live, "answered": answered}))
    }

    /// `run.mode`: the owner's own choice of an agent's permission mode, from its chat (Ask first,
    /// Accept edits, Auto). It takes effect at once: stored for every later turn, sent to a running
    /// Claude turn, and the daemon answers the harness's permission requests that the mode covers,
    /// the one waiting now included. A harness that takes no per-turn mode (Codex app-server)
    /// still gets the daemon's answers. Without `mode`, the run's mode.
    pub fn owner_run_mode(self: &Arc<Self>, run_id: &str, mode: Option<&str>) -> Result<Value> {
        let run = self.run(run_id)?;
        let pi = run.harness == crate::pi::HARNESS;
        let Some(words) = mode.filter(|m| !m.is_empty()) else {
            let current = if pi { self.run_overseer_mode(run_id).map(str::to_string) }
                else { self.store.lock().unwrap().run_approval(run_id) };
            let level_auto = !pi && current.is_none() && self.store.lock().unwrap().overseer_level_auto();
            return Ok(json!({"run_id": run_id, "mode": current, "label": current.as_deref().map(label), "from_level": level_auto}));
        };
        let mode = normalize(words).ok_or_else(|| anyhow!("{words:?} is not a mode; choose Ask first, Accept edits or Auto"))?;
        // Pi has no standing write grant. Never fall back to the daemon's
        // automatic answers when the harness refuses this mode.
        if pi && !honours(&run.harness, mode) {
            bail!("Pi requires approval for each workspace change. Choose Ask first.");
        }
        if crate::adapters::check_turn_options(&run.harness, None, Some(mode), 0).is_ok() {
            return self.set_agent_mode(run_id, mode, json!({"by": "owner", "cause": "owner"}));
        }
        if run.harness == "generic" {
            bail!("{} asks no permissions through Overseer", run.title);
        }
        {
            let store = self.store.lock().unwrap();
            let launch: Value = store.conn.query_row("SELECT launch FROM runs WHERE id=?1", [run_id], |r| r.get::<_, Option<String>>(0))?.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Value::Null);
            let mut launch = if launch.is_object() { launch } else { json!({"generic": {}}) };
            let generic = if launch.get("generic").is_some() { &mut launch["generic"] } else { &mut launch };
            generic["approve"] = json!(mode);
            store.conn.execute("UPDATE runs SET launch=?2 WHERE id=?1", rusqlite::params![run_id, launch.to_string()])?;
        }
        self.emit(Some(&run.task_id), Some(run_id), "overseer_action", "owner", "exact", json!({"action": "mode", "mode": mode, "label": label(mode), "live": true, "by": "owner"}))?;
        let answered = self.answer_covered_permission(run_id);
        Ok(json!({"run_id": run_id, "mode": mode, "label": label(mode), "live": true, "answered": answered}))
    }

    /// The permission request a run is waiting on, allowed when its mode now covers it. True when
    /// one was answered.
    pub fn answer_covered_permission(&self, run_id: &str) -> bool {
        let Ok(run) = self.run(run_id) else { return false };
        let Some(a) = run.attention.as_ref().filter(|a| a["kind"] == "permission") else { return false };
        let (Some(request), tool) = (a["request_id"].as_str().map(str::to_string), a["tool"].as_str().unwrap_or("").to_string()) else { return false };
        let typed = a["typed_native"] == true;
        // A typed request names its family; a Claude tool request also carries the tool's own
        // name, so Accept edits covers its edits as it does in the legacy path.
        let named = a["native_tool"].as_str().filter(|t| typed && !t.is_empty() && a["tool"] == "Native tool request");
        let covered = self.store.lock().unwrap().approval_covers(&run, named.unwrap_or(if typed { "native request" } else { &tool }));
        if covered.is_none() {
            return false;
        }
        let revision = if typed { a["revision"].as_i64() } else { None };
        // The owner's standing choice (the run's mode, or Overseer's level Auto) is the owner's
        // answer. A request that arrives while the daemon tails the harness has no owner entrance
        // on this thread, and the typed path refused it as unqualified: Auto never covered a
        // Claude or Codex app-server request that came after Auto was set (the same "Native tool request" asked again and again in Auto).
        let answer = || self.answer_permission_revision(run_id, &request, true, "", false, revision);
        let result = if typed {
            crate::server::with_native_authority(crate::server::NativeAuthority::LocalOwner, answer)
        } else {
            answer()
        };
        match result {
            Ok(r) => {
                if typed {
                    let shown = named.map(str::to_string).unwrap_or(tool);
                    let _ = self.emit(Some(&run.task_id), Some(run_id), "permission", "daemon", "exact",
                        json!({"kind": "permission", "request_id": request, "tool": shown, "auto_allowed": covered, "delivery": r["delivery"]}));
                }
                true
            }
            Err(e) => {
                crate::log(&format!("mode: could not answer {run_id}'s waiting request: {e}"));
                false
            }
        }
    }

    /// After the owner set Overseer's level to Auto: every waiting permission it now covers is
    /// answered. Returns how many.
    pub fn answer_covered_permissions(&self) -> usize {
        let waiting: Vec<String> = {
            let store = self.store.lock().unwrap();
            let mut stmt = match store.conn.prepare("SELECT id FROM runs WHERE status='waiting_for_user' AND attention IS NOT NULL") { Ok(s) => s, Err(_) => return 0 };
            let ids = stmt.query_map([], |r| r.get::<_, String>(0)).map(|rows| rows.filter_map(|r| r.ok()).collect()).unwrap_or_default();
            ids
        };
        waiting.iter().filter(|id| self.answer_covered_permission(id)).count()
    }
}

/// Tools a mode lets through without asking: Accept edits covers file edits, Auto everything
/// but a question to the owner. None for Ask first.
pub fn mode_covers(mode: &str, tool: &str) -> bool {
    if matches!(tool, "AskUserQuestion" | "ExitPlanMode" | "EnterPlanMode") {
        return false;
    }
    match mode {
        "auto" => true,
        "acceptEdits" => matches!(tool, "Write" | "Edit" | "MultiEdit" | "NotebookEdit" | "apply_patch" | "fileChange" | "file_change" | "edit" | "write" | "patch"),
        _ => false,
    }
}

impl crate::store::Store {
    /// The permission mode the owner (or Overseer, with the owner's yes) set on a run, if any.
    pub fn run_approval(&self, run_id: &str) -> Option<String> {
        let launch: Value = self.conn.query_row("SELECT launch FROM runs WHERE id=?1", [run_id], |r| r.get::<_, Option<String>>(0)).ok().flatten().and_then(|s| serde_json::from_str(&s).ok())?;
        let generic = launch.get("generic").unwrap_or(&launch);
        generic["approve"].as_str().or(generic["opts"]["mode"].as_str()).filter(|m| ["manual", "acceptEdits", "auto"].contains(m)).map(str::to_string)
    }

    /// Overseer's level is Auto (the owner's choice, on the Mac).
    pub fn overseer_level_auto(&self) -> bool {
        self.conn.query_row("SELECT level FROM overseer_sessions WHERE archived_ms IS NULL ORDER BY started_ms DESC LIMIT 1", [], |r| r.get::<_, Option<String>>(0)).ok().flatten().as_deref() == Some("auto")
    }

    /// Why the daemon may allow `tool` for `run` without asking the owner: the run's own mode, or,
    /// for an agent left in its default mode, Overseer's level Auto. Never for Overseer's own run,
    /// a Swarm member or a read-only (audit) run, whose permissions are fixed by their launch.
    pub fn approval_covers(&self, run: &crate::store::Run, tool: &str) -> Option<&'static str> {
        // Pi edits always need an individual decision, including edits that
        // were waiting when the owner enabled Auto.
        if run.harness == crate::pi::HARNESS {
            return None;
        }
        let launch: Value = self.conn.query_row("SELECT launch FROM runs WHERE id=?1", [&run.id], |r| r.get::<_, Option<String>>(0)).ok().flatten().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Value::Null);
        let generic = launch.get("generic").unwrap_or(&launch);
        if generic["audit_read_only"] == true || generic["swarm_worker"] == true || !generic["swarm_tools"].is_null() || generic["sandbox"] == "read-only" {
            return None;
        }
        // A read-only agent's requests are the owner's to answer, whatever Overseer's level.
        if matches!(generic["opts"]["mode"].as_str(), Some("plan" | "read-only")) {
            return None;
        }
        let is_overseer: bool = self.conn.query_row("SELECT EXISTS(SELECT 1 FROM overseer_sessions WHERE run_id=?1)", [&run.id], |r| r.get(0)).unwrap_or(false);
        if is_overseer {
            return None;
        }
        // Gemini has no Auto: on Gemini, Auto (the run's, or Overseer's level) covers what Accept
        // edits covers, so its commands still reach the owner (docs/rfcs/gemini-harness.md).
        let gemini = run.harness == crate::gemini_bridge::HARNESS;
        match self.run_approval(&run.id) {
            Some(mode) if gemini && mode == "auto" => mode_covers("acceptEdits", tool).then_some("Auto mode (Accept edits on Gemini)"),
            Some(mode) => mode_covers(&mode, tool).then_some(if mode == "auto" { "Auto mode" } else { "Accept edits mode" }),
            None if gemini => (self.overseer_level_auto() && mode_covers("acceptEdits", tool)).then_some("Overseer's level is Auto (Accept edits on Gemini)"),
            None => (self.overseer_level_auto() && mode_covers("auto", tool)).then_some("Overseer's level is Auto"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_owner_s_words_for_each_mode() {
        assert_eq!(normalize("Ask first"), Some("manual"));
        assert_eq!(normalize("ask-first mode"), Some("manual"));
        assert_eq!(normalize("Accept edits"), Some("acceptEdits"));
        assert_eq!(normalize("acceptEdits"), Some("acceptEdits"));
        assert_eq!(normalize("Auto"), Some("auto"));
        assert_eq!(normalize("auto mode"), Some("auto"));
        assert_eq!(normalize("bypassPermissions"), None);
        assert_eq!(normalize("plan"), None);
        assert_eq!(label("acceptEdits"), "Accept edits");
    }

    #[test]
    fn read_only_is_each_harness_own_setting_or_a_refusal() {
        assert!(is_read_only("read-only") && is_read_only("Read only") && is_read_only("plan mode"));
        assert!(!is_read_only("Auto") && !is_read_only("Accept edits") && !is_read_only(""));
        assert!(require_read_only("claude").is_ok() && require_read_only("codex-app").is_ok());
        let refused = require_read_only("opencode").unwrap_err();
        assert_eq!(refused.downcast_ref::<crate::server::ProtoError>().unwrap().code, READ_ONLY_UNSUPPORTED_CODE);

        let mut claude = json!({});
        keep_in_auto_launch("claude", READ_ONLY, &mut claude).unwrap();
        assert_eq!(claude["opts"]["mode"], "plan");

        let mut codex = json!({"approval": "on-request", "sandbox": "workspace-write"});
        keep_in_auto_launch("codex-app", READ_ONLY, &mut codex).unwrap();
        assert_eq!((codex["approval"].as_str(), codex["sandbox"].as_str()), (Some("never"), Some("read-only")));

        let mut local = json!({"approval": "on-request", "sandbox": "workspace-write"});
        keep_in_auto_launch("opencode", READ_ONLY, &mut local).unwrap();
        assert_eq!((local["approval"].as_str(), local["sandbox"].as_str()), (Some("never"), Some("read-only")));
        assert!(keep_in_auto_launch("opencode", "Ask first", &mut local).is_err());
    }

    #[test]
    fn what_each_mode_lets_through_without_asking() {
        assert!(mode_covers("auto", "Bash") && mode_covers("auto", "Write") && mode_covers("auto", "native request"));
        assert!(!mode_covers("auto", "AskUserQuestion") && !mode_covers("auto", "ExitPlanMode"));
        assert!(mode_covers("acceptEdits", "Edit") && mode_covers("acceptEdits", "apply_patch") && !mode_covers("acceptEdits", "Bash"));
        assert!(!mode_covers("manual", "Write"));
    }
}
