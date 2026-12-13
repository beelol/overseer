//! The `gemini` harness (docs/rfcs/gemini-harness.md): Google's Gemini CLI driven over the Agent
//! Client Protocol (`gemini --acp`, JSON-RPC 2.0, one JSON object per line on stdio).
//!
//! A run's supervisor starts `overseerd gemini-bridge <gemini> [gemini args…] --`, one process
//! per turn like every other harness. The bridge starts `gemini --acp`, acts as the ACP client
//! (initialize, session/new or session/load, session/set_mode, session/prompt), and speaks the
//! same small line protocol with the daemon as the opencode-serve bridge:
//!
//! - standard input, one JSON object per line: `{"op":"start",…}` first, then
//!   `{"op":"permission","id":…,"reply":"once"|"always"|"reject"}` and `{"op":"abort"}`;
//! - standard output, one JSON object per line with a `b` field (`ready`, `session`, `running`,
//!   `delta`, `text`, `tool`, `permission`, `context`, `usage`, `signin`, `error`, `note`,
//!   `turn_done`), which `parse` turns into the daemon's normalized events.
//!
//! The bridge never offers ACP file-system or terminal capabilities: Gemini reads and writes the
//! worktree itself, as every other harness does. It never sends `yolo`: bypass is not a mode
//! Overseer has, and any argument that would set it is refused before Gemini starts.

use crate::adapters::Norm;
use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

pub const HARNESS: &str = "gemini";
pub const PROVIDER: &str = "google";

/// Which agent a bridge drives. Gemini CLI (`gemini --acp`) and Antigravity's CLI (`agy acp`)
/// speak the same protocol; only how they start, name their modes and report a few things differ.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Flavor {
    #[default]
    Gemini,
    Antigravity,
}

impl Flavor {
    pub fn name(self) -> &'static str {
        match self {
            Flavor::Gemini => "Gemini",
            Flavor::Antigravity => "Antigravity",
        }
    }
}

// ------------------------------------------------------------------ permission modes

/// Overseer's modes, by the names every adapter uses, so a handoff keeps its mode as it is.
pub const MODES: &[&str] = &["plan", "manual", "acceptEdits", "auto"];
pub const DEFAULT_MODE: &str = "manual";

/// The bridge's environment variable naming an agent's channel file (`channel_launch_args`):
/// `{"mcpServers": [the ACP entry of Overseer's server], "allowed": [agy's names of its tools]}`.
/// Read by the bridge only, and removed from agy's environment.
pub const ACP_MCP_ENV: &str = "OVERSEER_ACP_MCP";

/// An agent's channel to Overseer on Antigravity: the ACP servers each session gets and the
/// tools allowed without asking. None (no servers, nothing allowed) without a channel file.
#[derive(Default)]
pub struct AcpChannel {
    pub servers: Vec<Value>,
    pub allowed: Vec<String>,
}

impl AcpChannel {
    pub fn read(path: Option<&std::ffi::OsStr>) -> Result<AcpChannel> {
        let Some(path) = path else { return Ok(AcpChannel::default()) };
        let body: Value = serde_json::from_slice(&std::fs::read(path).with_context(|| format!("could not read Overseer's channel file {}", Path::new(path).display()))?)?;
        Ok(AcpChannel {
            servers: body["mcpServers"].as_array().cloned().unwrap_or_default(),
            allowed: body["allowed"].as_array().into_iter().flatten().filter_map(|t| t.as_str().map(str::to_string)).collect(),
        })
    }

    /// The option that allows a permission request for one of the channel's own tools, by agy's
    /// typed tool name; any other request goes to the owner.
    pub fn allows(&self, params: &Value) -> Option<String> {
        let name = params["toolCall"]["name"].as_str()?;
        if !self.allowed.iter().any(|t| t == name) {
            return None;
        }
        let options = params["options"].as_array()?;
        chosen_option(options, "once")
    }
}

/// Gemini CLI's approval mode for an Overseer mode (Gemini's `ApprovalMode` ids, as ACP's
/// `session/set_mode` takes them). Gemini has no classifier-based Auto, so Auto runs as Accept
/// edits, which is stricter, and says so. Nothing maps to `yolo`.
pub fn approval_mode(mode: &str) -> Result<&'static str> {
    Ok(match mode {
        "plan" => "plan",
        "manual" => "default",
        "acceptEdits" | "auto" => "autoEdit",
        other => bail!("{HARNESS} does not take permission mode {other:?} (choose {})", MODES.join(", ")),
    })
}

/// The same mode as Gemini CLI's `--approval-mode` flag spells it.
fn approval_flag(mode: &str) -> Result<&'static str> {
    Ok(match approval_mode(mode)? {
        "autoEdit" => "auto_edit",
        other => other,
    })
}

/// What the owner is told about a mode that Gemini cannot run exactly.
pub fn mode_note(mode: &str) -> Option<&'static str> {
    (mode == "auto").then_some("Gemini has no Auto mode: this turn runs as Accept edits, so commands still ask first.")
}

/// The mode a run of another harness keeps on Gemini, never looser: Codex's sandboxes become
/// Plan or Accept edits; Auto stays Auto (and runs as Accept edits).
pub fn carried_mode(from_harness: &str, mode: Option<&str>) -> &'static str {
    match (from_harness, mode) {
        (_, Some("plan")) | (_, Some("read-only")) => "plan",
        (_, Some("acceptEdits")) | (_, Some("workspace-write")) => "acceptEdits",
        (_, Some("auto")) => "auto",
        (_, Some("manual")) => "manual",
        ("codex", None) | ("codex-app", None) => "acceptEdits",
        _ => DEFAULT_MODE,
    }
}

/// Gemini arguments that would loosen or replace what the bridge sets: bypass, another
/// approval mode, or a second protocol. Refused, whoever adds them (a task's extra arguments
/// or a mod's `add_args`).
pub fn forbidden_arg(arg: &str) -> bool {
    let a = arg.to_ascii_lowercase();
    let name = a.split('=').next().unwrap_or(&a);
    matches!(name, "-y" | "--yolo" | "--approval-mode" | "--acp" | "--experimental-acp" | "-p" | "--prompt" | "-i" | "--prompt-interactive" | "--allowed-tools" | "--resume" | "-r")
        || a.contains("yolo")
}

// ------------------------------------------------------------------ what the daemon sends

pub fn start_line(prompt: &str, model: Option<&str>, mode: &str, session: Option<&str>) -> String {
    format!("{}\n", json!({"op": "start", "prompt": prompt, "model": model, "mode": mode, "session": session}))
}

/// The start request of an Antigravity turn: also the effort (agy's thought level) and the
/// pictures to send with the prompt, each as its MIME type and file.
pub fn agy_start_line(prompt: &str, model: Option<&str>, effort: Option<&str>, mode: &str, session: Option<&str>, images: &[(String, std::path::PathBuf)], roots: &[String]) -> String {
    let images: Vec<Value> = images.iter().map(|(mime, path)| json!({"mime": mime, "path": path})).collect();
    format!("{}\n", json!({"op": "start", "prompt": prompt, "model": model, "effort": effort, "mode": mode, "session": session, "images": images, "roots": roots}))
}

/// `always`: the owner chose the request's "Allow for this session" offer.
pub fn permission_line(request_id: &str, allow: bool, always: bool) -> String {
    let reply = match (allow, always) {
        (true, true) => "always",
        (true, false) => "once",
        _ => "reject",
    };
    format!("{}\n", json!({"op": "permission", "id": request_id, "reply": reply}))
}

pub fn abort_line() -> String {
    format!("{}\n", json!({"op": "abort"}))
}

/// The pieces of a launch that differ from other harnesses: the program is `overseerd` itself,
/// and Gemini's own arguments end at `--`, so extra arguments land before it.
pub fn launch_parts(gemini: &Path, prompt: &str, model: Option<&str>, mode: Option<&str>, session: Option<&str>) -> Result<(String, Vec<String>, String)> {
    let mode = mode.unwrap_or(DEFAULT_MODE);
    approval_mode(mode)?;
    let exe = std::env::current_exe()?.display().to_string();
    Ok((exe, vec!["gemini-bridge".into(), gemini.display().to_string(), "--".into()], start_line(prompt, model, mode, session)))
}

/// The launch of an Antigravity turn: `overseerd antigravity-bridge <agy> --`, which starts
/// `agy acp` itself in the account's environment.
/// `roots`: the turn's skill folders, each an extra workspace root (its `.agents/skills`).
pub fn agy_launch_parts(agy: &Path, prompt: &str, model: Option<&str>, effort: Option<&str>, mode: Option<&str>, session: Option<&str>, images: &[(String, std::path::PathBuf)], roots: &[String]) -> Result<(String, Vec<String>, String)> {
    let mode = mode.unwrap_or(DEFAULT_MODE);
    agy_wanted_mode(mode)?;
    let exe = std::env::current_exe()?.display().to_string();
    Ok((exe, vec!["antigravity-bridge".into(), agy.display().to_string(), "--".into()], agy_start_line(prompt, model, effort, mode, session, images, roots)))
}

/// The mode Overseer asks agy for: agy's own names (`agy acp` 1.5.21's session modes default,
/// accept-edits, auto and plan). Nothing maps to a bypass.
pub fn agy_wanted_mode(mode: &str) -> Result<&'static str> {
    Ok(match mode {
        "plan" => "plan",
        "manual" => "default",
        "acceptEdits" => "accept-edits",
        "auto" => "auto",
        other => bail!("antigravity does not take permission mode {other:?} (choose {})", MODES.join(", ")),
    })
}

/// The mode an Antigravity session runs in, from the modes agy lists for it: Auto only when agy
/// offers it, else Accept edits, which is stricter, with what the owner is told.
/// Overseer's mode for one of agy's own mode ids; None for any other.
pub fn overseer_mode_of_agy(id: &str) -> Option<&'static str> {
    match id {
        "default" => Some("manual"),
        "accept-edits" => Some("acceptEdits"),
        "plan" => Some("plan"),
        "auto" => Some("auto"),
        _ => None,
    }
}

pub fn agy_session_mode(mode: &str, offered: &[String]) -> Result<(&'static str, Option<&'static str>)> {
    let wanted = agy_wanted_mode(mode)?;
    if offered.iter().any(|m| m == wanted) {
        return Ok((wanted, None));
    }
    if wanted == "auto" && offered.iter().any(|m| m == "accept-edits") {
        return Ok(("accept-edits", Some("Antigravity does not offer its Auto mode for this account: this turn runs as Accept edits, so commands still ask first.")));
    }
    bail!("Antigravity does not offer the {wanted} mode for this session")
}

// ------------------------------------------------------------------ bridge lines to normalized events

fn text(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_string()
}

fn clip(s: &str, max: usize) -> String {
    crate::adapters::truncate(s, max)
}

/// The words of an ACP tool-call content list: text blocks, and the path of each diff.
fn content_text(content: &Value) -> String {
    let mut out = Vec::new();
    for c in content.as_array().into_iter().flatten() {
        match c["type"].as_str() {
            Some("content") => {
                if let Some(t) = c["content"]["text"].as_str() {
                    out.push(t.to_string());
                }
            }
            Some("diff") => out.push(format!("diff {}", text(&c["path"]))),
            _ => {}
        }
    }
    out.join("\n")
}

fn diff_of(content: &Value) -> Option<(String, String)> {
    content.as_array()?.iter().find(|c| c["type"] == "diff").map(|c| {
        let old = c["oldText"].as_str().unwrap_or_default();
        let new = c["newText"].as_str().unwrap_or_default();
        let mut diff = String::new();
        for l in old.lines() {
            diff.push_str(&format!("-{l}\n"));
        }
        for l in new.lines() {
            diff.push_str(&format!("+{l}\n"));
        }
        (text(&c["path"]), diff)
    })
}

/// The name a permission request is shown and matched by: `edit` for a file edit (so Accept edits
/// covers it, as for every harness), `command: …` for a shell command, else the kind and title.
pub fn permission_title(kind: &str, title: &str) -> String {
    match kind {
        "edit" | "delete" | "move" => "edit".to_string(),
        "execute" => format!("command: {}", clip(title, 200)),
        "" => clip(title, 200),
        other => format!("{other}: {}", clip(title, 200)),
    }
}

/// One line of the bridge's output as the daemon's normalized events.
pub fn parse(v: &Value) -> Vec<Norm> {
    match v["b"].as_str().unwrap_or_default() {
        "ready" => vec![Norm::Ignored],
        "session" => vec![Norm::Session(text(&v["id"]))],
        "running" => vec![Norm::Running],
        "delta" => vec![Norm::TextDelta(clip(&text(&v["text"]), 16384))],
        "text" => vec![Norm::TextBlockStart, Norm::Text { role: text(&v["role"]), text: clip(&text(&v["text"]), 16384) }],
        "tool" => {
            let (name, status, id) = (text(&v["name"]), text(&v["status"]), text(&v["id"]));
            let mut out = Vec::new();
            if status == "completed" {
                if let Some(paths) = v["paths"].as_array().filter(|p| !p.is_empty()) {
                    out.push(Norm::FileChange { paths: paths.iter().filter_map(|p| p.as_str().map(str::to_string)).collect(), kind: text(&v["kind"]), confidence: "tool-input" });
                }
            }
            if status == "pending" || status == "in_progress" || status.is_empty() {
                out.push(Norm::Tool { name: name.clone(), id: Some(id.clone()), summary: clip(&format!("{} [{}]", v["input"], if status.is_empty() { "pending" } else { &status }), 1000) });
            }
            // agy 1.5.25: a skill use is its completed `read_file` of the skill's SKILL.md.
            if status == "completed" && v["kind"] == "read" {
                let path = Path::new(v["input"]["Path"].as_str().unwrap_or_default());
                if let (Some("SKILL.md"), Some(dir)) = (path.file_name().and_then(|n| n.to_str()), path.parent()) {
                    out.push(Norm::SkillServed { dir: dir.display().to_string(), text: None });
                }
            }
            let output = v["output"].as_str().map(|o| clip(o, 8192));
            out.push(Norm::ToolDetail { id, input: Some(v["input"].clone()).filter(|i| !i.is_null()), output, status: Some(status.clone()).filter(|s| !s.is_empty()), is_error: status == "failed", exit_code: None });
            out
        }
        "permission" => {
            let always = v["always"].as_str().map(|label| json!({"label": label}));
            let (tool, input) = match (v["name"].as_str().filter(|n| !n.is_empty()), v["raw"].as_object()) {
                // Antigravity: agy's own tool name and typed input, with the path and diff it asked about.
                (Some(name), Some(raw)) => {
                    let mut input = Value::Object(raw.clone());
                    for key in ["path", "diff", "call"] {
                        input[key] = v[key].clone();
                    }
                    (name.to_string(), input)
                }
                _ => (permission_title(&text(&v["kind"]), &text(&v["title"])),
                      json!({"title": v["title"], "kind": v["kind"], "detail": v["detail"], "path": v["path"], "diff": v["diff"], "call": v["call"]})),
            };
            vec![Norm::Permission { request_id: text(&v["id"]), tool, input, always }]
        }
        "context" => vec![Norm::Context(json!({"used": v["used"], "window": v["window"]}))],
        "mode" => vec![Norm::Mode(text(&v["mode"]))],
        "effort" => vec![Norm::Effort(text(&v["effort"]))],
        "commands" => vec![Norm::Commands(json!({"harness": v["harness"], "slash_commands": v["names"]}))],
        "usage" => vec![Norm::Usage(json!({"tokens": v["tokens"], "model": v["model"], "models": v["models"]}))],
        "signin" => vec![
            Norm::Text { role: "system".into(), text: clip(&text(&v["text"]), 2000) },
            Norm::Error { class: "auth".into(), message: clip(&text(&v["message"]), 2000), semantic_authority: true },
        ],
        "error" => vec![Norm::Error { class: text(&v["class"]), message: clip(&text(&v["message"]), 2000), semantic_authority: true }],
        "note" => vec![Norm::Text { role: "system".into(), text: clip(&text(&v["text"]), 2000) }],
        "turn_done" => vec![Norm::TurnDone { ok: v["ok"] == true, summary: v["summary"].as_str().map(|s| clip(s, 300)) }],
        _ => vec![Norm::Unparsed(clip(&v.to_string(), 4000))],
    }
}

// ------------------------------------------------------------------ ACP messages to bridge lines

/// A JSON-RPC error from Gemini as an Overseer error class. ACP's `auth_required` (-32000) is a
/// sign-in; 429 is the account's limit (a usage limit when Gemini says it is a quota).
pub fn error_class(code: i64, message: &str) -> &'static str {
    if code == -32000 {
        return "auth";
    }
    let class = crate::bridge_words::classify(message);
    let m = message.to_ascii_lowercase();
    if m.contains("resource_exhausted") || m.contains("quota") {
        return "quota";
    }
    if code == 429 && class != "quota" {
        return "rate_limit";
    }
    class
}

/// A JSON-RPC error from agy as an Overseer error class, from its code only: ACP's `auth_required`
/// (-32000) is a sign-in. agy 1.5.21 types no limit, so nothing else is guessed from its words.
pub fn agy_error_class(code: i64) -> &'static str {
    if code == -32000 { "auth" } else { "other" }
}

pub const AGY_SIGN_IN: &str = "Antigravity is not signed in for this account. In Overseer, open Accounts, choose this Antigravity account and Sign in. Then start this task again.";

pub const SIGN_IN: &str = "Gemini is not signed in for this account. In Overseer, open Accounts, choose this Gemini account and Sign in: a terminal opens Gemini in the account's own folder. Choose \"Sign in with Google\" with a Gemini Code Assist Standard or Enterprise account (set GOOGLE_CLOUD_PROJECT in that folder's .gemini/.env), or Vertex AI. Then start this task again.";

/// What the bridge remembers of a turn while it follows the agent's updates.
#[derive(Default)]
pub struct Turn {
    pub flavor: Flavor,
    /// The worktree: only files in it are the agent's file activity (agy also writes its own
    /// notes, such as a plan, in its home folder).
    pub cwd: String,
    /// The reply being written, sent as one `text` line when something else begins.
    reply: String,
    /// Tool call id → (title, kind, agy's own tool name), so an update can name its tool.
    tools: HashMap<String, (String, String, String)>,
    pub model: Option<String>,
    /// Updates are dropped while `session/load` replays the conversation.
    pub replaying: bool,
    /// The agy mode this turn runs in (the one the bridge set, or agy's own change since).
    pub mode: Option<String>,
    /// agy's thought level for this turn: the one the bridge set (else agy's first update), or agy's own change since.
    pub effort: Option<String>,
    /// The slash commands last sent: agy repeats the same list, and only a change is sent again.
    commands: Option<Vec<Value>>,
}

impl Turn {
    /// The reply written so far, as a finished `text` line.
    pub fn flush(&mut self) -> Vec<Value> {
        if self.reply.trim().is_empty() {
            self.reply.clear();
            return Vec::new();
        }
        let t = std::mem::take(&mut self.reply);
        vec![json!({"b": "text", "role": "assistant", "text": t})]
    }

    /// One `session/update` notification's `update` as zero or more lines for the daemon.
    pub fn update(&mut self, u: &Value) -> Vec<Value> {
        if self.replaying {
            return Vec::new();
        }
        let kind = u["sessionUpdate"].as_str().unwrap_or_default();
        match kind {
            "agent_message_chunk" => {
                let t = u["content"]["text"].as_str().unwrap_or_default();
                if t.is_empty() {
                    return Vec::new();
                }
                self.reply.push_str(t);
                vec![json!({"b": "delta", "text": t})]
            }
            "tool_call" => {
                let mut out = self.flush();
                let id = text(&u["toolCallId"]);
                let title = text(&u["title"]);
                let tkind = text(&u["kind"]);
                self.tools.insert(id.clone(), (title.clone(), tkind.clone(), text(&u["name"])));
                let status = u["status"].as_str().unwrap_or("pending");
                out.push(self.tool_line(&id, status, u));
                out
            }
            "tool_call_update" => {
                let id = text(&u["toolCallId"]);
                if let Some(t) = u["title"].as_str() {
                    if let Some(entry) = self.tools.get_mut(&id) {
                        entry.0 = t.to_string();
                    }
                }
                let Some(status) = u["status"].as_str() else { return Vec::new() };
                if status != "completed" && status != "failed" {
                    return Vec::new();
                }
                vec![self.tool_line(&id, status, u)]
            }
            // agy's options now (AC-362): a thought level other than the turn's is agy's own
            // change, and the agent's effort follows it. Only the typed `thought_level` option is read.
            "config_option_update" if self.flavor == Flavor::Antigravity => {
                let level = u["configOptions"].as_array().into_iter().flatten()
                    .find(|o| o["id"] == "thought_level").and_then(|o| o["currentValue"].as_str());
                match (level, self.effort.as_deref()) {
                    (Some(now), Some(was)) if now != was => {
                        self.effort = Some(now.to_string());
                        vec![json!({"b": "effort", "effort": clip(now, 40)})]
                    }
                    (Some(now), None) => {
                        self.effort = Some(now.to_string());
                        Vec::new()
                    }
                    _ => Vec::new(),
                }
            }
            "usage_update" => vec![json!({"b": "context", "used": u["used"], "window": u["size"]})],
            // agy's slash commands, by name (Gemini's are not offered in Overseer).
            "available_commands_update" if self.flavor == Flavor::Antigravity => {
                let names: Vec<Value> = u["availableCommands"].as_array().into_iter().flatten().take(256)
                    .filter_map(|c| c["name"].as_str()).map(|n| json!(clip(n, 80))).collect();
                if self.commands.as_ref() == Some(&names) {
                    return Vec::new();
                }
                self.commands = Some(names.clone());
                vec![json!({"b": "commands", "harness": "antigravity", "names": names})]
            }
            "current_mode_update" => {
                let id = text(&u["currentModeId"]);
                if id == "yolo" {
                    // Never reached through Overseer; said plainly if Gemini reports it anyway.
                    return vec![json!({"b": "note", "text": format!("{} reports YOLO mode, which Overseer never sets; the bridge stops this turn.", self.flavor.name())})];
                }
                // agy changed its own mode (not the answer to the bridge's set_mode): the agent's
                // mode follows it. Only agy's four typed mode ids are known.
                if self.flavor != Flavor::Antigravity || self.mode.as_deref() == Some(id.as_str()) {
                    return Vec::new();
                }
                let Some(mode) = overseer_mode_of_agy(&id) else { return Vec::new() };
                self.mode = Some(id);
                vec![json!({"b": "mode", "mode": mode})]
            }
            // Thoughts, plans, the commands list and the user's own words are not output.
            _ => Vec::new(),
        }
    }

    fn tool_line(&self, id: &str, status: &str, u: &Value) -> Value {
        let (title, tkind, native) = self.tools.get(id).cloned().unwrap_or_default();
        let paths: Vec<String> = if status == "completed" && matches!(tkind.as_str(), "edit" | "delete" | "move") {
            let mut p: Vec<String> = u["content"].as_array().into_iter().flatten().filter(|c| c["type"] == "diff").filter_map(|c| c["path"].as_str().map(str::to_string)).collect();
            if p.is_empty() {
                p = u["locations"].as_array().into_iter().flatten().filter_map(|l| l["path"].as_str().map(str::to_string)).collect();
            }
            p
        } else {
            Vec::new()
        };
        let output = content_text(&u["content"]);
        let mut line = match self.flavor {
            Flavor::Gemini => json!({"b": "tool", "id": id, "name": if title.is_empty() { tkind.clone() } else { title.clone() }, "kind": tkind, "status": status,
                "input": {"title": title, "kind": tkind, "locations": u["locations"]}, "paths": paths}),
            // agy names each tool (`name`) and sends its typed input (`rawInput`): shown as they are.
            Flavor::Antigravity => {
                let inside = |p: &String| !self.cwd.is_empty() && std::path::Path::new(p).starts_with(&self.cwd);
                let paths: Vec<String> = paths.into_iter().filter(inside).collect();
                let name = if native.is_empty() { if title.is_empty() { tkind.clone() } else { title.clone() } } else { native };
                json!({"b": "tool", "id": id, "name": name, "kind": tkind, "status": status, "input": u["rawInput"], "paths": paths})
            }
        };
        if !output.is_empty() && status != "pending" {
            line["output"] = json!(output);
        }
        line
    }
}

/// A `session/request_permission` request as a `permission` line. `id` is the JSON-RPC id, as
/// text, that the owner's answer names.
pub fn permission_request(id: &str, params: &Value) -> Value {
    let call = &params["toolCall"];
    let options = params["options"].as_array().cloned().unwrap_or_default();
    let always = options.iter().find(|o| o["kind"] == "allow_always" && o["optionId"] == "proceed_always").or_else(|| options.iter().find(|o| o["kind"] == "allow_always"))
        .and_then(|o| o["name"].as_str()).map(str::to_string);
    let (path, diff) = match diff_of(&call["content"]) {
        Some((p, d)) => (Some(p), Some(clip(&d, 8192))),
        None => (call["locations"][0]["path"].as_str().map(str::to_string), None),
    };
    json!({"b": "permission", "id": id, "title": call["title"], "kind": call["kind"], "detail": clip(&content_text(&call["content"]), 4000),
           "path": path, "diff": diff, "call": call["toolCallId"], "always": always})
}

/// A permission request as a `permission` line for `flavor`. agy names the tool it asks about
/// (`name`) and sends its typed input (`rawInput`), as in its tool calls, so the request is shown by
/// them, as the step itself is.
pub fn permission_request_for(flavor: Flavor, id: &str, params: &Value) -> Value {
    let mut line = permission_request(id, params);
    if flavor == Flavor::Antigravity {
        line["name"] = params["toolCall"]["name"].clone();
        line["raw"] = params["toolCall"]["rawInput"].clone();
    }
    line
}

/// The option the owner's answer picks among the offered ones: allow once, allow for this
/// session, or reject once. None when Gemini offered no such option.
pub fn chosen_option(options: &[Value], reply: &str) -> Option<String> {
    let kind = match reply {
        "always" => "allow_always",
        "once" => "allow_once",
        _ => "reject_once",
    };
    let pick = |k: &str| options.iter().find(|o| o["kind"] == k && (k != "allow_always" || o["optionId"] == "proceed_always"))
        .or_else(|| options.iter().find(|o| o["kind"] == k)).and_then(|o| o["optionId"].as_str()).map(str::to_string);
    pick(kind).or_else(|| if reply == "always" { pick("allow_once") } else if reply != "once" { pick("reject_always") } else { None })
}

/// Usage of a finished prompt (ACP `PromptResponse.usage`, Gemini's `_meta.quota.model_usage`).
pub fn usage_line(result: &Value, model: Option<&str>) -> Option<Value> {
    let u = &result["usage"];
    if !u.is_object() {
        return None;
    }
    let models: Vec<Value> = result["_meta"]["quota"]["model_usage"].as_array().cloned().unwrap_or_default();
    let model = model.map(str::to_string).or_else(|| models.first().and_then(|m| m["model"].as_str()).map(str::to_string));
    Some(json!({"b": "usage", "model": model, "models": models,
        "tokens": {"input": u["inputTokens"], "output": u["outputTokens"], "cached": u["cachedReadTokens"], "cache_write": u["cachedWriteTokens"], "thought": u["thoughtTokens"], "total": u["totalTokens"]}}))
}

/// The end of a prompt as a `turn_done` line.
pub fn done_line(stop: &str) -> Value {
    done_line_for(Flavor::Gemini, stop)
}

/// The end of a prompt (ACP's `stopReason`) as a `turn_done` line naming the agent.
pub fn done_line_for(flavor: Flavor, stop: &str) -> Value {
    let name = flavor.name();
    match stop {
        "end_turn" => json!({"b": "turn_done", "ok": true}),
        "cancelled" => json!({"b": "turn_done", "ok": false, "summary": "interrupted"}),
        "max_tokens" => json!({"b": "turn_done", "ok": false, "summary": format!("{name} stopped: the context window is full")}),
        "max_turn_requests" => json!({"b": "turn_done", "ok": false, "summary": format!("{name} stopped: too many steps in one turn, or a loop")}),
        "refusal" => json!({"b": "turn_done", "ok": false, "summary": format!("{name} refused to continue")}),
        other => json!({"b": "turn_done", "ok": false, "summary": format!("{name} stopped: {other}")}),
    }
}

// ------------------------------------------------------------------ the bridge process

enum Msg {
    Agent(Value),
    AgentClosed,
    Op(Value),
    StdinClosed,
}

fn say(line: &Value) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
}

static STOP: AtomicBool = AtomicBool::new(false);

extern "C" fn on_signal(_: libc::c_int) {
    STOP.store(true, Ordering::SeqCst);
}

struct Agent {
    child: Child,
    stdin: ChildStdin,
    next: i64,
}

impl Agent {
    fn send(&mut self, v: &Value) -> Result<()> {
        writeln!(self.stdin, "{v}").context("the agent closed its input")?;
        self.stdin.flush()?;
        Ok(())
    }

    fn request(&mut self, method: &str, params: Value) -> Result<i64> {
        self.next += 1;
        let id = self.next;
        self.send(&json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}))?;
        Ok(id)
    }

    fn notify(&mut self, method: &str, params: Value) -> Result<()> {
        self.send(&json!({"jsonrpc": "2.0", "method": method, "params": params}))
    }

    fn reply(&mut self, id: &Value, result: Value) -> Result<()> {
        self.send(&json!({"jsonrpc": "2.0", "id": id, "result": result}))
    }

    fn refuse(&mut self, id: &Value, code: i64, message: &str) -> Result<()> {
        self.send(&json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}}))
    }

    fn stop(&mut self) {
        unsafe {
            libc::kill(self.child.id() as i32, libc::SIGTERM);
        }
        let until = Instant::now() + Duration::from_secs(3);
        while Instant::now() < until {
            if matches!(self.child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// What a request of Overseer's came back with.
enum Answer {
    Result(Value),
    Error(i64, String),
}

struct Bridge {
    agent: Agent,
    rx: mpsc::Receiver<Msg>,
    turn: Turn,
    /// Permission requests waiting on the owner: JSON-RPC id (as text) → (id, options).
    waiting: BTreeMap<String, (Value, Vec<Value>)>,
    session: String,
    aborted: bool,
    channel: AcpChannel,
}

impl Bridge {
    /// Handles everything that arrives until the answer to request `id`.
    fn wait_for(&mut self, id: i64, timeout: Option<Duration>) -> Result<Answer> {
        let until = timeout.map(|t| Instant::now() + t);
        let name = self.turn.flavor.name();
        loop {
            if STOP.load(Ordering::SeqCst) && !self.aborted {
                self.abort()?;
            }
            let msg = match self.rx.recv_timeout(Duration::from_millis(200)) {
                Ok(m) => m,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if until.is_some_and(|u| Instant::now() > u) {
                        bail!("{name} did not answer in time");
                    }
                    continue;
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => bail!("{name} stopped"),
            };
            match msg {
                Msg::Agent(v) => {
                    if v.get("method").is_some() {
                        self.from_agent(&v)?;
                    } else if v["id"].as_i64() == Some(id) {
                        if let Some(e) = v.get("error").filter(|e| !e.is_null()) {
                            let message = e["message"].as_str().map(str::to_string).unwrap_or_else(|| format!("{name} failed"));
                            let detail = e["data"]["details"].as_str().or(e["data"].as_str()).map(|d| format!(": {d}")).unwrap_or_default();
                            return Ok(Answer::Error(e["code"].as_i64().unwrap_or(0), format!("{message}{detail}")));
                        }
                        return Ok(Answer::Result(v["result"].clone()));
                    }
                }
                Msg::AgentClosed => bail!("{name} exited before it answered"),
                Msg::Op(op) => self.from_daemon(&op)?,
                Msg::StdinClosed => {
                    if !self.aborted {
                        self.abort()?;
                    }
                }
            }
        }
    }

    fn from_agent(&mut self, v: &Value) -> Result<()> {
        let method = v["method"].as_str().unwrap_or_default();
        match (method, v.get("id")) {
            ("session/update", None) => {
                for line in self.turn.update(&v["params"]["update"]) {
                    say(&line);
                }
            }
            ("session/request_permission", Some(id)) => {
                let key = match id { Value::String(s) => s.clone(), other => other.to_string() };
                let options = v["params"]["options"].as_array().cloned().unwrap_or_default();
                for line in self.turn.flush() {
                    say(&line);
                }
                if self.aborted {
                    self.agent.reply(id, json!({"outcome": {"outcome": "cancelled"}}))?;
                    return Ok(());
                }
                if let Some(option) = self.channel.allows(&v["params"]) {
                    self.agent.reply(id, json!({"outcome": {"outcome": "selected", "optionId": option}}))?;
                    return Ok(());
                }
                self.waiting.insert(key.clone(), (id.clone(), options));
                say(&permission_request_for(self.turn.flavor, &key, &v["params"]));
            }
            (_, Some(id)) => {
                // File system, terminal or anything newer: not offered, so refused at once and said.
                self.agent.refuse(id, -32601, &format!("Overseer does not offer {method}"))?;
                say(&json!({"b": "note", "text": format!("{} asked Overseer for {method}, which Overseer does not offer; it was refused.", self.turn.flavor.name())}));
            }
            _ => {}
        }
        Ok(())
    }

    fn from_daemon(&mut self, op: &Value) -> Result<()> {
        match op["op"].as_str() {
            Some("permission") => {
                let key = text(&op["id"]);
                let Some((id, options)) = self.waiting.remove(&key) else { return Ok(()) };
                let reply = op["reply"].as_str().unwrap_or("reject");
                match chosen_option(&options, reply) {
                    Some(option) => self.agent.reply(&id, json!({"outcome": {"outcome": "selected", "optionId": option}}))?,
                    None => self.agent.reply(&id, json!({"outcome": {"outcome": "cancelled"}}))?,
                }
            }
            Some("abort") => self.abort()?,
            _ => {}
        }
        Ok(())
    }

    fn abort(&mut self) -> Result<()> {
        self.aborted = true;
        // Every request still waiting is answered first, so nothing in Gemini is left hanging.
        for (_, (id, _)) in std::mem::take(&mut self.waiting) {
            let _ = self.agent.reply(&id, json!({"outcome": {"outcome": "cancelled"}}));
        }
        if !self.session.is_empty() {
            let session = self.session.clone();
            let _ = self.agent.notify("session/cancel", json!({"sessionId": session}));
        }
        Ok(())
    }

    /// An error answer as the bridge's last lines.
    fn failed(&mut self, code: i64, message: &str) {
        for line in self.turn.flush() {
            say(&line);
        }
        let flavor = self.turn.flavor;
        let message = if flavor == Flavor::Antigravity && crate::antigravity::account_refused(message) { crate::antigravity::ACCOUNT_REFUSED } else { message };
        let class = match flavor { Flavor::Gemini => error_class(code, message), Flavor::Antigravity => agy_error_class(code) };
        let steps = match flavor { Flavor::Gemini => SIGN_IN, Flavor::Antigravity => AGY_SIGN_IN };
        if class == "auth" {
            say(&json!({"b": "signin", "text": steps, "message": format!("{} needs a sign-in: {message}", flavor.name())}));
        } else {
            say(&json!({"b": "error", "class": class, "message": message, "code": code}));
        }
        say(&json!({"b": "turn_done", "ok": false, "summary": clip(message, 300)}));
    }
}

/// `overseerd gemini-bridge <gemini> [gemini args…] --`. Exit code 0 when the turn ended (well or
/// badly) and was reported; 1 when the bridge itself could not do its work.
pub fn main(args: &[String]) -> i32 {
    main_for(args, Flavor::Gemini)
}

/// `overseerd <gemini-bridge|antigravity-bridge> <program> [args…] --` for either agent.
pub fn main_for(args: &[String], flavor: Flavor) -> i32 {
    match bridge(args, flavor) {
        Ok(()) => 0,
        Err(e) => {
            say(&json!({"b": "error", "class": "other", "message": format!("{e:#}")}));
            say(&json!({"b": "turn_done", "ok": false, "summary": format!("{e}")}));
            1
        }
    }
}

fn follow_stdin(tx: mpsc::Sender<Msg>, first: mpsc::Sender<Value>) {
    std::thread::spawn(move || {
        let mut started = false;
        for line in std::io::stdin().lock().lines().map_while(|l| l.ok()) {
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            if !started && v["op"] == "start" {
                started = true;
                let _ = first.send(v);
            } else if tx.send(Msg::Op(v)).is_err() {
                return;
            }
        }
        let _ = tx.send(Msg::StdinClosed);
    });
}

fn bridge(args: &[String], flavor: Flavor) -> Result<()> {
    let program = args.first().ok_or_else(|| anyhow!("usage: overseerd gemini-bridge|antigravity-bridge <program> [args…] --"))?;
    let extra: Vec<String> = args[1..].iter().take_while(|a| *a != "--").cloned().collect();
    let refused = |a: &String| match flavor { Flavor::Gemini => forbidden_arg(a), Flavor::Antigravity => crate::antigravity::forbidden_arg(a) };
    if let Some(a) = extra.iter().find(|a| refused(a)) {
        bail!("the {} argument {a} is not allowed: Overseer sets its protocol and mode itself, and never bypass", flavor.name());
    }
    unsafe {
        libc::signal(libc::SIGINT, on_signal as *const () as libc::sighandler_t);
        libc::signal(libc::SIGTERM, on_signal as *const () as libc::sighandler_t);
    }
    let (tx, rx) = mpsc::channel::<Msg>();
    let (first_tx, first_rx) = mpsc::channel::<Value>();
    follow_stdin(tx.clone(), first_tx);
    let start = first_rx.recv_timeout(Duration::from_secs(30)).map_err(|_| anyhow!("no start request arrived on standard input"))?;
    let prompt = text(&start["prompt"]);
    // `{"op":"start","catalog":true}` asks agy what the account offers, with no turn (run_agy_catalog).
    let catalog = flavor == Flavor::Antigravity && start["catalog"] == true;
    if prompt.is_empty() && !catalog {
        bail!("the start request needs a prompt");
    }
    let mode = start["mode"].as_str().unwrap_or(DEFAULT_MODE).to_string();
    let model = start["model"].as_str().filter(|m| !m.is_empty()).map(str::to_string);
    let cwd = std::env::current_dir()?;

    let mut cmd = Command::new(program);
    let channel = match flavor {
        Flavor::Antigravity => AcpChannel::read(std::env::var_os(ACP_MCP_ENV).as_deref())?,
        Flavor::Gemini => AcpChannel::default(),
    };
    cmd.env_remove(ACP_MCP_ENV);
    // agy takes its mode, model and effort over the protocol, per session; Gemini on its argv.
    let approval = match flavor {
        Flavor::Gemini => {
            let approval = approval_mode(&mode)?;
            cmd.arg("--acp").args(["--approval-mode", approval_flag(&mode)?]);
            if let Some(m) = &model {
                cmd.args(["--model", m]);
            }
            approval
        }
        Flavor::Antigravity => {
            cmd.arg("acp");
            agy_wanted_mode(&mode)?
        }
    };
    // agy's refusal of an account also sends the person to Google's account verification, which
    // Overseer never shows: from that line on, agy's stderr is dropped (the turn says it plainly).
    let stderr = if flavor == Flavor::Antigravity { Stdio::piped() } else { Stdio::inherit() };
    cmd.args(&extra).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(stderr);
    let mut child = cmd.spawn().with_context(|| format!("could not start {} ({program})", flavor.name()))?;
    let stdin = child.stdin.take().ok_or_else(|| anyhow!("no input to {}", flavor.name()))?;
    let stdout = child.stdout.take().ok_or_else(|| anyhow!("no output from {}", flavor.name()))?;
    if let Some(err) = child.stderr.take() {
        std::thread::spawn(move || {
            let mut refused = false;
            for line in BufReader::new(err).lines().map_while(|l| l.ok()) {
                refused = refused || crate::antigravity::account_refused(&line);
                if !refused {
                    eprintln!("{line}");
                }
            }
        });
    }
    {
        let tx = tx.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(|l| l.ok()) {
                match serde_json::from_str::<Value>(&line) {
                    Ok(v) => {
                        if tx.send(Msg::Agent(v)).is_err() {
                            return;
                        }
                    }
                    // Anything that is not protocol goes to the error stream, as Gemini's own logs do.
                    Err(_) => eprintln!("{line}"),
                }
            }
            let _ = tx.send(Msg::AgentClosed);
        });
    }
    drop(tx);
    let turn = Turn { flavor, cwd: cwd.display().to_string(), model: model.clone(), ..Default::default() };
    let mut b = Bridge { agent: Agent { child, stdin, next: 0 }, rx, turn, waiting: BTreeMap::new(), session: String::new(), aborted: false, channel };
    let session = start["session"].as_str().filter(|s| !s.is_empty());
    let outcome = match flavor {
        Flavor::Gemini => run_turn(&mut b, &prompt, &mode, approval, session, &cwd),
        Flavor::Antigravity if catalog => run_agy_catalog(&mut b, &cwd),
        Flavor::Antigravity => run_agy_turn(&mut b, &start, &mode, session, &cwd),
    };
    b.agent.stop();
    outcome
}

fn run_turn(b: &mut Bridge, prompt: &str, mode: &str, approval: &str, session: Option<&str>, cwd: &Path) -> Result<()> {
    let init = b.agent.request("initialize", json!({"protocolVersion": 1,
        "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false},
        "clientInfo": {"name": "overseer", "title": "Overseer", "version": env!("CARGO_PKG_VERSION")}}))?;
    let info = match b.wait_for(init, Some(Duration::from_secs(60)))? {
        Answer::Result(r) => r,
        Answer::Error(code, m) => {
            b.failed(code, &format!("Gemini did not start its protocol: {m}"));
            return Ok(());
        }
    };
    say(&json!({"b": "ready", "version": info["agentInfo"]["version"], "protocol": info["protocolVersion"], "mode": mode, "approval": approval, "model": b.turn.model}));
    let cwd = cwd.display().to_string();
    let session_id = match session {
        Some(id) => {
            if info["agentCapabilities"]["loadSession"] != true {
                b.failed(0, "this Gemini CLI cannot load an earlier session, so the conversation cannot continue");
                return Ok(());
            }
            b.turn.replaying = true;
            let req = b.agent.request("session/load", json!({"sessionId": id, "cwd": cwd, "mcpServers": []}))?;
            let answer = b.wait_for(req, Some(Duration::from_secs(120)))?;
            b.turn.replaying = false;
            match answer {
                Answer::Result(_) => id.to_string(),
                Answer::Error(code, m) => {
                    b.failed(code, &format!("Gemini could not load session {id}: {m}"));
                    return Ok(());
                }
            }
        }
        None => {
            let req = b.agent.request("session/new", json!({"cwd": cwd, "mcpServers": []}))?;
            match b.wait_for(req, Some(Duration::from_secs(120)))? {
                Answer::Result(r) => {
                    let id = text(&r["sessionId"]);
                    if id.is_empty() {
                        bail!("Gemini started a session without an id");
                    }
                    id
                }
                Answer::Error(code, m) => {
                    b.failed(code, &m);
                    return Ok(());
                }
            }
        }
    };
    b.session = session_id.clone();
    say(&json!({"b": "session", "id": session_id}));
    let req = b.agent.request("session/set_mode", json!({"sessionId": session_id, "modeId": approval}))?;
    let mut stricter = None;
    if let Answer::Error(code, m) = b.wait_for(req, Some(Duration::from_secs(30)))? {
        // Gemini keeps a folder it does not trust in its default mode. Asking first is stricter,
        // so the turn goes on that way and says so; anything else stops the turn.
        let fallback = if approval != "default" { Some(b.agent.request("session/set_mode", json!({"sessionId": session_id, "modeId": "default"}))?) } else { None };
        match fallback.map(|req| b.wait_for(req, Some(Duration::from_secs(30)))).transpose()? {
            Some(Answer::Result(_)) => stricter = Some(m),
            _ => {
                b.failed(code, &format!("Gemini did not take the {approval} approval mode: {m}"));
                return Ok(());
            }
        }
    }
    if let Some(why) = stricter {
        say(&json!({"b": "note", "text": format!("Gemini would not run this turn in {approval} ({why}), so it asks Overseer before every edit and command; Overseer answers only what this task's mode allows.")}));
    } else if let Some(note) = mode_note(mode) {
        say(&json!({"b": "note", "text": note}));
    }
    say(&json!({"b": "running"}));
    let req = b.agent.request("session/prompt", json!({"sessionId": session_id, "prompt": [{"type": "text", "text": prompt}]}))?;
    match b.wait_for(req, None)? {
        Answer::Result(r) => {
            for line in b.turn.flush() {
                say(&line);
            }
            if let Some(u) = usage_line(&r, b.turn.model.as_deref()) {
                say(&u);
            }
            let stop = r["stopReason"].as_str().unwrap_or("end_turn");
            say(&done_line(if b.aborted && stop == "end_turn" { "cancelled" } else { stop }));
        }
        Answer::Error(code, m) => b.failed(code, &m),
    }
    Ok(())
}

/// The prompt's content blocks: the text, then each picture as an ACP image block.
fn prompt_blocks(prompt: &str, images: &Value) -> Result<Vec<Value>> {
    use base64::Engine;
    let mut blocks = vec![json!({"type": "text", "text": prompt})];
    for image in images.as_array().into_iter().flatten() {
        let path = text(&image["path"]);
        let data = std::fs::read(&path).with_context(|| format!("could not read the picture {path}"))?;
        blocks.push(json!({"type": "image", "mimeType": text(&image["mime"]), "data": base64::engine::general_purpose::STANDARD.encode(data)}));
    }
    Ok(blocks)
}

/// A request that must succeed before the prompt; its error ends the turn, said plainly.
fn settle(b: &mut Bridge, method: &str, params: Value, what: &str) -> Result<Option<Value>> {
    let req = b.agent.request(method, params)?;
    match b.wait_for(req, Some(Duration::from_secs(60)))? {
        Answer::Result(r) => Ok(Some(r)),
        Answer::Error(code, m) => {
            b.failed(code, &format!("{what}: {m}"));
            Ok(None)
        }
    }
}

/// `initialize`, as Overseer's client: no file system or terminal offered to agy.
fn agy_initialize(b: &mut Bridge) -> Result<Option<Value>> {
    let init = json!({"protocolVersion": 1,
        "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false},
        "clientInfo": {"name": "overseer", "title": "Overseer", "version": env!("CARGO_PKG_VERSION")}});
    settle(b, "initialize", init, "Antigravity did not start its protocol")
}

/// What an Antigravity account offers, with no turn: a new session's models, thought levels and
/// plan, as a `catalog` line, or agy's typed error (a sign-in when it is -32000). The session is
/// closed again where agy offers that.
fn run_agy_catalog(b: &mut Bridge, cwd: &Path) -> Result<()> {
    let Some(info) = agy_initialize(b)? else { return Ok(()) };
    let params = json!({"cwd": cwd.display().to_string(), "mcpServers": []});
    let Some(opened) = settle(b, "session/new", params, "Antigravity could not start a conversation")? else { return Ok(()) };
    // With what agy's protocol said it can do (`initialize`'s typed `agentCapabilities`).
    let mut line = catalog_line(&opened);
    line["agent"] = info["agentCapabilities"].clone();
    say(&line);
    let id = text(&opened["sessionId"]);
    if info["agentCapabilities"]["sessionCapabilities"]["close"].is_object() && !id.is_empty() {
        let req = b.agent.request("session/close", json!({"sessionId": id}))?;
        let _ = b.wait_for(req, Some(Duration::from_secs(10)));
    }
    Ok(())
}

/// A session's typed offer as a `catalog` line: the `model` and `thought_level` options (each value
/// with agy's name, and the current one) and the account's plan (`_meta.antigravity.tier.name`).
pub fn catalog_line(opened: &Value) -> Value {
    let option = |id: &str| opened["configOptions"].as_array().into_iter().flatten().find(|o| o["id"] == id).cloned().unwrap_or(Value::Null);
    let values = |o: &Value| -> Vec<Value> {
        o["options"].as_array().into_iter().flatten().filter_map(|v| Some(json!({"id": v["value"].as_str()?, "name": v["name"]}))).collect()
    };
    let (model, effort) = (option("model"), option("thought_level"));
    json!({"b": "catalog", "models": values(&model), "model": model["currentValue"], "efforts": values(&effort), "effort": effort["currentValue"],
           "tier": opened["_meta"]["antigravity"]["tier"]["name"]})
}

/// Whether `value` is one of the offered `list` (`[{id, name}]`), else what agy offers instead.
fn agy_offers(list: &Value, value: &str, what: &str) -> Result<()> {
    let ids: Vec<&str> = list.as_array().into_iter().flatten().filter_map(|v| v["id"].as_str()).collect();
    if ids.contains(&value) {
        return Ok(());
    }
    bail!("Antigravity does not offer the {what} {value} for this account (it offers {})", if ids.is_empty() { "none".to_string() } else { ids.join(", ") })
}

/// How to choose `model`: agy's `model` option when it is one of its values, else `session/set_model`
/// when it is one of the session's `availableModels`; anything else is refused before the turn.
fn agy_model_request(session: &str, model: &str, offered: &Value, opened: &Value) -> Result<(&'static str, Value)> {
    let option = agy_offers(&offered["models"], model, "model");
    if option.is_ok() {
        return Ok(("session/set_config_option", json!({"sessionId": session, "configId": "model", "value": model})));
    }
    let available = opened["models"]["availableModels"].as_array().into_iter().flatten().any(|m| m["modelId"] == model);
    if available {
        return Ok(("session/set_model", json!({"sessionId": session, "modelId": model})));
    }
    option.map(|()| ("", Value::Null))
}

/// One Antigravity turn over `agy acp`: a new session, or the same one resumed (agy replays
/// nothing on `session/resume`); then the mode, model and effort agy offers for it; then the prompt.
fn run_agy_turn(b: &mut Bridge, start: &Value, mode: &str, session: Option<&str>, cwd: &Path) -> Result<()> {
    let Some(info) = agy_initialize(b)? else { return Ok(()) };
    say(&json!({"b": "ready", "version": info["agentInfo"]["version"], "protocol": info["protocolVersion"], "mode": mode, "model": b.turn.model}));

    let cwd = cwd.display().to_string();
    let servers = b.channel.servers.clone();
    let mut params = json!({"sessionId": session, "cwd": cwd, "mcpServers": servers});
    // The turn's skill folders, as extra workspace roots where agy offers them.
    let roots: Vec<Value> = start["roots"].as_array().cloned().unwrap_or_default();
    if !roots.is_empty() && info["agentCapabilities"]["sessionCapabilities"]["additionalDirectories"].is_object() {
        params["additionalDirectories"] = json!(roots);
    }
    let opened = match session {
        Some(id) => {
            let method = if info["agentCapabilities"]["sessionCapabilities"]["resume"].is_object() { "session/resume" } else { "session/load" };
            b.turn.replaying = method == "session/load";
            let opened = settle(b, method, params, &format!("Antigravity could not continue conversation {id}"))?;
            b.turn.replaying = false;
            opened.map(|r| (id.to_string(), r))
        }
        None => settle(b, "session/new", { let mut p = params.clone(); p.as_object_mut().unwrap().remove("sessionId"); p }, "Antigravity could not start a conversation")?
            .map(|r| (text(&r["sessionId"]), r)),
    };
    let Some((session_id, opened)) = opened else { return Ok(()) };
    if session_id.is_empty() {
        bail!("Antigravity started a conversation without an id");
    }
    b.session = session_id.clone();
    say(&json!({"b": "session", "id": session_id}));

    // The mode, from the modes agy lists for this session.
    let offered: Vec<String> = opened["modes"]["availableModes"].as_array().into_iter().flatten().filter_map(|m| m["id"].as_str()).map(str::to_string).collect();
    let (agy_mode, note) = match agy_session_mode(mode, &offered) {
        Ok(found) => found,
        Err(e) => {
            b.failed(0, &e.to_string());
            return Ok(());
        }
    };
    b.turn.mode = Some(agy_mode.to_string());
    if settle(b, "session/set_mode", json!({"sessionId": session_id, "modeId": agy_mode}), &format!("Antigravity did not take the {agy_mode} mode"))?.is_none() {
        return Ok(());
    }
    if let Some(note) = note {
        say(&json!({"b": "note", "text": note}));
    }

    // The model and the effort (agy's thought level), each only as this session offers it.
    // agy's first thought-level update is the turn's level when Overseer sets none: its session
    // answer is not (a recorded `session/resume` answered high while agy's update said low).
    let offered = catalog_line(&opened);
    if let Some(model) = start["model"].as_str().filter(|m| !m.is_empty()) {
        let request = match agy_model_request(&session_id, model, &offered, &opened) {
            Ok(request) => request,
            Err(e) => {
                b.failed(0, &e.to_string());
                return Ok(());
            }
        };
        if settle(b, request.0, request.1, &format!("Antigravity did not take the model {model}"))?.is_none() {
            return Ok(());
        }
    }
    if let Some(effort) = start["effort"].as_str().filter(|e| !e.is_empty()) {
        if let Err(e) = agy_offers(&offered["efforts"], effort, "effort") {
            b.failed(0, &e.to_string());
            return Ok(());
        }
        b.turn.effort = Some(effort.to_string());
        let params = json!({"sessionId": session_id, "configId": "thought_level", "value": effort});
        if settle(b, "session/set_config_option", params, &format!("Antigravity did not take the effort {effort}"))?.is_none() {
            return Ok(());
        }
    }

    say(&json!({"b": "running"}));
    let prompt = prompt_blocks(&text(&start["prompt"]), &start["images"])?;
    let req = b.agent.request("session/prompt", json!({"sessionId": session_id, "prompt": prompt}))?;
    match b.wait_for(req, None)? {
        Answer::Result(r) => {
            for line in b.turn.flush() {
                say(&line);
            }
            if let Some(u) = usage_line(&r, b.turn.model.as_deref()) {
                say(&u);
            }
            let stop = r["stopReason"].as_str().unwrap_or("end_turn");
            say(&done_line_for(Flavor::Antigravity, if b.aborted && stop == "end_turn" { "cancelled" } else { stop }));
        }
        Answer::Error(code, m) => b.failed(code, &m),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_mode_maps_to_a_gemini_approval_mode_and_none_to_yolo() {
        assert_eq!(approval_mode("manual").unwrap(), "default");
        assert_eq!(approval_mode("acceptEdits").unwrap(), "autoEdit");
        assert_eq!(approval_mode("auto").unwrap(), "autoEdit");
        assert_eq!(approval_mode("plan").unwrap(), "plan");
        assert!(approval_mode("bypassPermissions").is_err() && approval_mode("yolo").is_err());
        assert_eq!(approval_flag("acceptEdits").unwrap(), "auto_edit");
        assert!(mode_note("auto").unwrap().contains("Accept edits") && mode_note("manual").is_none());
        for m in MODES {
            assert_ne!(approval_mode(m).unwrap(), "yolo");
        }
    }

    #[test]
    fn bypass_and_protocol_arguments_are_refused() {
        for a in ["--yolo", "-y", "--approval-mode=yolo", "--approval-mode", "--acp", "--experimental-acp", "-p", "--resume", "--YOLO"] {
            assert!(forbidden_arg(a), "{a}");
        }
        for a in ["--sandbox", "--include-directories", "src", "--debug"] {
            assert!(!forbidden_arg(a), "{a}");
        }
    }

    #[test]
    fn a_mode_carried_to_gemini_is_never_looser() {
        assert_eq!(carried_mode("claude", Some("plan")), "plan");
        assert_eq!(carried_mode("codex", Some("read-only")), "plan");
        assert_eq!(carried_mode("codex", None), "acceptEdits");
        assert_eq!(carried_mode("claude", Some("auto")), "auto");
        assert_eq!(carried_mode("claude", Some("bypassPermissions")), "manual");
        assert_eq!(carried_mode("opencode-serve", None), "manual");
    }

    #[test]
    fn the_owner_s_answer_picks_the_offered_option() {
        // Gemini CLI 0.71's options for a shell command (acpUtils.ts toPermissionOptions).
        let options = vec![
            json!({"optionId": "proceed_always", "name": "Allow for this session", "kind": "allow_always"}),
            json!({"optionId": "proceed_once", "name": "Allow", "kind": "allow_once"}),
            json!({"optionId": "cancel", "name": "Reject", "kind": "reject_once"}),
        ];
        assert_eq!(chosen_option(&options, "once").as_deref(), Some("proceed_once"));
        assert_eq!(chosen_option(&options, "always").as_deref(), Some("proceed_always"));
        assert_eq!(chosen_option(&options, "reject").as_deref(), Some("cancel"));
        // A question (ask_user) offers no Always: Always falls back to once.
        let ask = &options[1..];
        assert_eq!(chosen_option(ask, "always").as_deref(), Some("proceed_once"));
    }

    #[test]
    fn errors_become_overseer_classes() {
        assert_eq!(error_class(-32000, "Authentication required"), "auth");
        assert_eq!(error_class(429, "Rate limit exceeded. Try again later."), "rate_limit");
        assert_eq!(error_class(429, "RESOURCE_EXHAUSTED: Quota exceeded for quota metric 'Gemini Code Assist requests per day'"), "quota");
        assert_eq!(error_class(500, "connect ECONNREFUSED 127.0.0.1:443"), "network");
    }

    #[test]
    fn updates_become_a_conversation() {
        let mut t = Turn::default();
        let mut lines = Vec::new();
        for u in [
            json!({"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": "hmm"}}),
            json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "I will "}}),
            json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "write it."}}),
            json!({"sessionUpdate": "tool_call", "toolCallId": "w1", "status": "pending", "title": "Write a.txt", "kind": "edit", "content": [{"type": "diff", "path": "/w/a.txt", "oldText": null, "newText": "hi"}], "locations": [{"path": "/w/a.txt"}]}),
            json!({"sessionUpdate": "tool_call_update", "toolCallId": "w1", "status": "in_progress"}),
            json!({"sessionUpdate": "tool_call_update", "toolCallId": "w1", "status": "completed", "content": [{"type": "diff", "path": "/w/a.txt", "oldText": null, "newText": "hi"}]}),
            json!({"sessionUpdate": "usage_update", "used": 1200, "size": 1048576}),
            json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "done"}}),
        ] {
            lines.extend(t.update(&u));
        }
        lines.extend(t.flush());
        let kinds: Vec<String> = lines.iter().map(|l| format!("{} {}", l["b"].as_str().unwrap(), l["status"].as_str().or(l["text"].as_str()).unwrap_or(""))).collect();
        assert_eq!(kinds, ["delta I will ", "delta write it.", "text I will write it.", "tool pending", "tool completed", "context ", "delta done", "text done"]);
        let norms: Vec<Norm> = lines.iter().flat_map(parse).collect();
        assert!(norms.contains(&Norm::FileChange { paths: vec!["/w/a.txt".into()], kind: "edit".into(), confidence: "tool-input" }));
        assert!(norms.iter().any(|n| matches!(n, Norm::Context(v) if v["window"] == 1048576)));
        assert!(norms.contains(&Norm::Text { role: "assistant".into(), text: "done".into() }));
    }

    /// agy 1.5.25, recorded (`fixtures/antigravity-skill-read`): the skill served as an extra
    /// workspace root, read with `read_file`, is one use of that folder.
    #[test]
    fn a_recorded_agy_skill_read_is_a_skill_use() {
        let mut t = Turn { flavor: Flavor::Antigravity, cwd: "/probe/work".into(), ..Default::default() };
        let mut lines: Vec<Value> = include_str!("../../fixtures/antigravity-skill-read/updates.jsonl").lines()
            .flat_map(|l| t.update(&serde_json::from_str(l).unwrap())).collect();
        lines.extend(t.flush());
        let used: Vec<Norm> = lines.iter().flat_map(parse).filter(|n| matches!(n, Norm::SkillServed { .. })).collect();
        assert_eq!(used, [Norm::SkillServed { dir: "/probe/served-root/.agents/skills/live-check".into(), text: None }]);
        assert!(lines.iter().any(|l| l["b"] == "text" && l["text"] == "LIVE-CHECK DELTA"));
        let start: Value = serde_json::from_str(agy_start_line("go", None, None, "auto", None, &[], &["/r".into()]).trim()).unwrap();
        assert_eq!(start["roots"], json!(["/r"]));
    }

    #[test]
    fn a_replayed_session_is_not_output_again() {
        let mut t = Turn { replaying: true, ..Default::default() };
        assert!(t.update(&json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "old"}})).is_empty());
        assert!(t.flush().is_empty());
    }

    #[test]
    fn a_permission_request_names_what_it_asks() {
        let params = json!({"sessionId": "s", "options": [
            {"optionId": "proceed_always", "name": "Allow for this session", "kind": "allow_always"},
            {"optionId": "proceed_once", "name": "Allow", "kind": "allow_once"},
            {"optionId": "cancel", "name": "Reject", "kind": "reject_once"}],
            "toolCall": {"toolCallId": "c1", "status": "pending", "title": "ls -la", "kind": "execute", "content": [], "locations": []}});
        let line = permission_request("7", &params);
        let norms = parse(&line);
        let Norm::Permission { request_id, tool, always, .. } = &norms[0] else { panic!("{norms:?}") };
        assert_eq!((request_id.as_str(), tool.as_str()), ("7", "command: ls -la"));
        assert_eq!(always.as_ref().unwrap()["label"], "Allow for this session");
        let edit = json!({"options": [], "toolCall": {"toolCallId": "c2", "title": "Edit a.txt", "kind": "edit", "content": [{"type": "diff", "path": "/w/a.txt", "oldText": "a", "newText": "b"}]}});
        let line = permission_request("8", &edit);
        assert_eq!(line["path"], "/w/a.txt");
        assert_eq!(line["diff"], "-a\n+b\n");
        let Norm::Permission { tool, .. } = &parse(&line)[0] else { panic!() };
        assert_eq!(tool, "edit");
        assert_eq!(permission_line("8", true, false), "{\"id\":\"8\",\"op\":\"permission\",\"reply\":\"once\"}\n");
    }

    #[test]
    fn usage_and_the_end_of_a_turn() {
        let r = json!({"stopReason": "end_turn", "usage": {"inputTokens": 10, "outputTokens": 5, "totalTokens": 15},
            "_meta": {"quota": {"model_usage": [{"model": "gemini-3-pro", "token_count": {"input_tokens": 10, "output_tokens": 5}}]}}});
        let u = usage_line(&r, None).unwrap();
        assert_eq!((u["model"].as_str(), u["tokens"]["total"].as_i64()), (Some("gemini-3-pro"), Some(15)));
        assert_eq!(parse(&done_line("end_turn")), vec![Norm::TurnDone { ok: true, summary: None }]);
        assert_eq!(parse(&done_line("cancelled")), vec![Norm::TurnDone { ok: false, summary: Some("interrupted".into()) }]);
        let signin = parse(&json!({"b": "signin", "text": SIGN_IN, "message": "Gemini needs a sign-in: Authentication required"}));
        assert!(matches!(&signin[1], Norm::Error { class, .. } if class == "auth"));
    }

    /// The `in` updates of a recorded `agy acp` session, in order.
    fn agy_updates(name: &str) -> Vec<Value> {
        let text = std::fs::read_to_string(format!("{}/../fixtures/transcripts/antigravity-acp/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap();
        text.lines().map(|l| serde_json::from_str::<Value>(l).unwrap())
            .filter(|r| r["dir"] == "in" && r["msg"]["method"] == "session/update").map(|r| r["msg"]["params"]["update"].clone()).collect()
    }

    #[test]
    fn agys_own_mode_change_is_a_mode_line_and_its_answer_to_set_mode_is_not() {
        let mut t = agy_turn();
        t.mode = Some("accept-edits".into());
        let update = |id: &str| json!({"sessionUpdate": "current_mode_update", "currentModeId": id});
        assert!(t.update(&update("accept-edits")).is_empty(), "the answer to the bridge's own set_mode");
        assert_eq!(t.update(&update("default")), vec![json!({"b": "mode", "mode": "manual"})]);
        assert!(t.update(&update("default")).is_empty(), "said once");
        assert_eq!(t.update(&update("plan")), vec![json!({"b": "mode", "mode": "plan"})]);
        assert!(t.update(&update("something-new")).is_empty(), "only agy's typed mode ids");
        assert!(matches!(parse(&json!({"b": "mode", "mode": "plan"})).as_slice(), [Norm::Mode(m)] if m == "plan"));
    }

    #[test]
    fn agys_own_thought_level_change_is_an_effort_line_and_its_answer_is_not() {
        let mut t = agy_turn();
        let update = |level: &str| json!({"sessionUpdate": "config_option_update", "configOptions": [
            {"id": "model", "currentValue": "gemini-4-hydrogen"}, {"id": "thought_level", "currentValue": level}]});
        assert!(t.update(&update("low")).is_empty(), "agy's first update is the turn's level when Overseer set none");
        assert!(t.update(&update("low")).is_empty(), "the answer to the bridge's own set_config_option");
        assert_eq!(t.update(&update("high")), vec![json!({"b": "effort", "effort": "high"})]);
        assert!(t.update(&update("high")).is_empty(), "said once");
        assert!(t.update(&json!({"sessionUpdate": "config_option_update", "configOptions": [{"id": "model", "currentValue": "x"}]})).is_empty());
        assert!(matches!(parse(&json!({"b": "effort", "effort": "high"})).as_slice(), [Norm::Effort(e)] if e == "high"));
    }

    fn agy_turn() -> Turn {
        Turn { flavor: Flavor::Antigravity, cwd: "{{CWD}}".into(), ..Default::default() }
    }

    #[test]
    fn antigravity_modes_are_agys_own_and_auto_only_where_agy_offers_it() {
        let all: Vec<String> = ["default", "accept-edits", "auto", "plan"].map(String::from).to_vec();
        assert_eq!(agy_session_mode("manual", &all).unwrap(), ("default", None));
        assert_eq!(agy_session_mode("acceptEdits", &all).unwrap(), ("accept-edits", None));
        assert_eq!(agy_session_mode("auto", &all).unwrap(), ("auto", None));
        assert_eq!(agy_session_mode("plan", &all).unwrap(), ("plan", None));
        let without: Vec<String> = all.iter().filter(|m| *m != "auto").cloned().collect();
        let (mode, note) = agy_session_mode("auto", &without).unwrap();
        assert_eq!(mode, "accept-edits");
        assert!(note.unwrap().contains("commands still ask first"));
        assert!(agy_wanted_mode("bypassPermissions").is_err() && agy_wanted_mode("yolo").is_err());
    }

    #[test]
    fn antigravity_errors_are_classed_by_their_code_only() {
        assert_eq!(agy_error_class(-32000), "auth");
        assert_eq!(agy_error_class(-32602), "other");
        assert_eq!(agy_error_class(429), "other", "agy types no limit; its words are not read");
        let refused = include_str!("../../fixtures/transcripts/antigravity/account-refused.meta.json");
        let said: Value = serde_json::from_str(refused).unwrap();
        assert!(crate::antigravity::account_refused(said["stderr"].as_str().unwrap().trim_start_matches("error: ")));
    }

    #[test]
    fn a_recorded_antigravity_session_reads_as_tools_files_commands_and_context() {
        let mut turn = agy_turn();
        let lines: Vec<Value> = agy_updates("session-2.jsonl").iter().flat_map(|u| turn.update(u)).collect();
        let tools: Vec<&Value> = lines.iter().filter(|l| l["b"] == "tool").collect();
        let edit = tools.iter().find(|t| t["name"] == "edit_file" && t["status"] == "completed").unwrap();
        assert_eq!(edit["paths"], json!(["{{CWD}}/a.txt"]));
        assert_eq!(edit["input"], json!({"Path": "{{CWD}}/a.txt", "Replacement": "one\ntwo", "Target": "one"}));
        let missing = tools.iter().find(|t| t["status"] == "failed").unwrap();
        assert_eq!((missing["name"].as_str(), missing["output"].as_str()), (Some("read_file"), Some("file does not exist")));
        let plan = tools.iter().find(|t| t["name"] == "write_file" && t["status"] == "completed").unwrap();
        assert_eq!(plan["paths"], json!([]), "agy's own plan file is not in the worktree");
        assert!(plan["input"]["ArtifactMetadata"]["UserFacing"] == true);
        assert!(tools.iter().any(|t| t["name"] == "invoke_subagent" && t["input"]["Role"] == "README Reader"));
        assert!(tools.iter().any(|t| t["name"] == "mcp_probe_ping" && t["output"] == "pong hi"));
        let commands = lines.iter().find(|l| l["b"] == "commands").unwrap();
        assert_eq!(commands["names"], json!(["goal", "compact", "schedule", "browser", "plan", "grill-me", "learn"]));
        assert_eq!(lines.iter().filter(|l| l["b"] == "commands").count(), 1, "agy's repeated, unchanged list is sent once");
        assert!(lines.iter().any(|l| l["b"] == "context" && l["window"] == 1048576));
        assert!(lines.iter().any(|l| l["b"] == "delta" && l["text"] == "checked."));
        assert!(!lines.iter().any(|l| l.to_string().contains("thought")), "thinking is not output, as for Claude Code");
    }

    #[test]
    fn a_recorded_antigravity_permission_request_names_agys_own_tool_and_input() {
        let read = |f: &str| std::fs::read_to_string(format!("{}/../fixtures/transcripts/antigravity-acp/{f}", env!("CARGO_MANIFEST_DIR"))).unwrap();
        let text = read("session.jsonl") + &read("session-2.jsonl");
        let asked: Vec<Value> = text.lines().map(|l| serde_json::from_str::<Value>(l).unwrap())
            .filter(|r| r["msg"]["method"] == "session/request_permission").map(|r| r["msg"]["params"].clone()).collect();
        let edit = asked.iter().find(|p| p["toolCall"]["name"] == "edit_file").unwrap();
        let Norm::Permission { tool, input, .. } = &parse(&permission_request_for(Flavor::Antigravity, "1", edit))[0] else { panic!() };
        assert_eq!(tool, "edit_file");
        assert_eq!((input["Path"].as_str(), input["path"].as_str()), (Some("{{CWD}}/a.txt"), Some("{{CWD}}/a.txt")));
        assert_eq!(input["diff"], "-one\n+one\n+two\n");
        let command = asked.iter().find(|p| p["toolCall"]["name"] == "run_command").unwrap();
        let Norm::Permission { tool, input, .. } = &parse(&permission_request_for(Flavor::Antigravity, "2", command))[0] else { panic!() };
        assert_eq!((tool.as_str(), input["CommandLine"].as_str()), ("run_command", command["toolCall"]["rawInput"]["CommandLine"].as_str()));
        let Norm::Permission { tool, .. } = &parse(&permission_request_for(Flavor::Gemini, "3", edit))[0] else { panic!() };
        assert_eq!(tool, "edit", "Gemini's requests keep their ACP kind and title");
    }

    #[test]
    fn antigravity_models_and_efforts_are_only_what_the_session_offers() {
        let text = std::fs::read_to_string(format!("{}/../fixtures/transcripts/antigravity-acp/session.jsonl", env!("CARGO_MANIFEST_DIR"))).unwrap();
        let opened = text.lines().map(|l| serde_json::from_str::<Value>(l).unwrap())
            .find(|r| r["dir"] == "in" && r["msg"]["result"]["configOptions"].is_array()).unwrap()["msg"]["result"].clone();
        let offered = catalog_line(&opened);
        assert_eq!((offered["model"].as_str(), offered["effort"].as_str(), offered["tier"].as_str()), (Some("gemini-4-hydrogen"), Some("high"), Some("Antigravity Starter Quota")));
        assert_eq!(offered["efforts"][3], json!({"id": "xhigh", "name": "Extra"}));
        // agy's model option, else one of the session's models; nothing else reaches agy.
        let (method, params) = agy_model_request("s", "gemini-4-hydrogen", &offered, &opened).unwrap();
        assert_eq!((method, &params["configId"], &params["value"]), ("session/set_config_option", &json!("model"), &json!("gemini-4-hydrogen")));
        assert_eq!(agy_model_request("s", "gemini-4-hydrogen-low", &offered, &opened).unwrap().0, "session/set_model");
        let refused = agy_model_request("s", "gemini-3-pro", &offered, &opened).unwrap_err().to_string();
        assert_eq!(refused, "Antigravity does not offer the model gemini-3-pro for this account (it offers gemini-4-hydrogen)");
        assert!(agy_offers(&offered["efforts"], "low", "effort").is_ok());
        assert!(agy_offers(&offered["efforts"], "ultra", "effort").unwrap_err().to_string().ends_with("(it offers low, medium, high, xhigh)"));
    }

    #[test]
    fn a_recorded_antigravity_prompt_result_gives_its_tokens_and_stop() {
        let text = std::fs::read_to_string(format!("{}/../fixtures/transcripts/antigravity-acp/session.jsonl", env!("CARGO_MANIFEST_DIR"))).unwrap();
        let results: Vec<Value> = text.lines().map(|l| serde_json::from_str::<Value>(l).unwrap()).filter(|r| r["msg"]["result"]["stopReason"].is_string()).map(|r| r["msg"]["result"].clone()).collect();
        let usage = usage_line(&results[0], Some("gemini-4-hydrogen-low")).unwrap();
        assert_eq!(usage["tokens"], json!({"input": 30054, "output": 538, "cached": 47076, "cache_write": 0, "thought": 305, "total": 77668}));
        let stops: Vec<&str> = results.iter().map(|r| r["stopReason"].as_str().unwrap()).collect();
        assert!(stops.contains(&"cancelled"));
        assert_eq!(done_line_for(Flavor::Antigravity, "cancelled")["summary"], "interrupted");
        assert_eq!(done_line_for(Flavor::Antigravity, "max_tokens")["summary"], "Antigravity stopped: the context window is full");
        assert_eq!(done_line_for(Flavor::Antigravity, "max_turn_requests")["summary"], "Antigravity stopped: too many steps in one turn, or a loop");
        assert_eq!(done_line_for(Flavor::Antigravity, "refusal")["summary"], "Antigravity refused to continue");
        assert_eq!(done_line_for(Flavor::Antigravity, "end_turn"), json!({"b": "turn_done", "ok": true}), "a normal end is quiet");
        assert!(stops.contains(&"end_turn"));
    }

    /// The bridge allows a recorded permission request without asking only for a tool of the
    /// agent's channel, by agy's typed tool name; any other server's tool goes to the owner.
    #[test]
    fn only_the_channels_own_tools_are_allowed_without_asking() {
        let rows = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures/transcripts/antigravity-acp/session-2.jsonl")).unwrap();
        let asked: Value = rows.lines().map(|l| serde_json::from_str::<Value>(l).unwrap())
            .find(|r| r["msg"]["method"] == "session/request_permission" && r["msg"]["params"]["toolCall"]["name"] == "mcp_probe_ping")
            .unwrap()["msg"]["params"].clone();
        let channel = |allowed: &[&str]| AcpChannel { servers: Vec::new(), allowed: allowed.iter().map(|t| t.to_string()).collect() };
        assert_eq!(channel(&["mcp_probe_ping"]).allows(&asked).as_deref(), Some("allow"), "agy's own option id for Allow");
        assert_eq!(channel(&[&crate::overseer::tool_offer::agy_tool_name("report")]).allows(&asked), None);
        assert_eq!(AcpChannel::default().allows(&asked), None);
        assert_eq!(crate::overseer::tool_offer::agy_tool_name("report"), "mcp_overseer_report");
    }

}
