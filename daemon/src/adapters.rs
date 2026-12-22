//! Harness adapters: how to launch each harness and how to turn its output into
//! normalized events. Parsing is deterministic and versioned (`PARSER_VERSION`).
//! Unknown lines are kept as raw output rather than guessed at.

use anyhow::{bail, Result};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};

// AC274 Task1 codec is deliberately not connected to the legacy attention path.
#[allow(dead_code)]
pub mod native_requests;
pub(crate) mod version;

pub const PARSER_VERSION: &str = "2026-09-24.1";

#[derive(Debug, Clone, PartialEq)]
pub enum Norm {
    Session(String),
    Running,
    Text { role: String, text: String },
    Tool { name: String, id: Option<String>, summary: String },
    /// Input and/or result of a tool call, joined to its `Tool` by id in the conversation view.
    ToolDetail { id: String, input: Option<Value>, output: Option<String>, status: Option<String>, is_error: bool, exit_code: Option<i64> },
    /// Actual app-server command completion. No exit code is inferred from prose.
    CommandResult { native_turn: String, tool: String, command: String, cwd: String, exit_code: i64, output: String },
    FileChange { paths: Vec<String>, kind: String, confidence: &'static str },
    /// A skill used from the folder it was read in, with the text served when the tool echoes it.
    SkillServed { dir: String, text: Option<String> },
    /// Native child run. `only_if_known` updates never create a child (e.g. a tool
    /// result whose tool_use id may not belong to a delegation).
    Child { native_id: String, parent_native: Option<String>, title: Option<String>, status: Option<String>, text: Option<String>, only_if_known: bool, evidence: String },
    Usage(Value),
    /// A native provider quota frame. The daemon validates and stores only
    /// normalized scoped fields, never this raw event payload.
    Quota(Value),
    /// `always`: what the harness offers to allow for the rest of the session, when it offers
    /// anything (AC-262's Always allow): `{"label", "suggestions"?}`.
    Permission { request_id: String, tool: String, input: Value, always: Option<Value> },
    Error { class: String, message: String, semantic_authority: bool },
    /// Only an explicit, bounded numeric native field can extend the
    /// transient health cooldown; prose is never parsed as Retry-After.
    ErrorRetryAfter { class: String, message: String, retry_after_ms: i64, semantic_authority: bool },
    TurnDone { ok: bool, summary: Option<String> },
    /// The harness's own notice that it retries a failed request and the turn goes on (Codex's
    /// error notification with `willRetry: true`, Claude Code's `system`/`api_retry`). Never a
    /// failure: the turn is judged by its end. `status` is the HTTP status, None for no answer.
    Retry { status: Option<u64>, kind: String, attempt: Option<u64>, of: Option<u64>, delay_ms: Option<u64>, message: String },
    /// JSON-RPC response to one of Overseer's requests (app-server transport).
    RpcResult { id: String, result: Value, error: Option<Value> },
    /// Text to write to the harness's stdin once the current batch is committed.
    Send(String),
    /// The harness reported its current turn id (needed to interrupt that turn).
    TurnId(String),
    /// Number of background tasks the harness reports as still running (Claude Code).
    BackgroundTasks(usize),
    /// A backgrounded task was launched (Claude Code `task_started` with `is_backgrounded`).
    BackgroundLaunched(String),
    /// A task finished and was reported (`task_notification`); for a backgrounded task Claude
    /// continues with another turn after the current result, even if it finished before it.
    BackgroundNotified(String),
    /// The main agent got a tool's result and calls the model again in the same turn (Claude
    /// Code): task notifications reported before this are read in that call.
    MainContinues,
    /// The commands a harness says this session offers (G3): Claude Code's `system/init`
    /// `slash_commands`, `skills` and `terminal_slash_commands`. Names only, bounded.
    Commands(Value),
    /// The harness changed the agent's permission mode itself (Overseer's mode name).
    Mode(String),
    /// The harness changed the agent's effort itself (its own effort value).
    Effort(String),
    /// The id of a message in the main conversation, as the harness keeps it (Claude Code's
    /// `uuid` on a main-chain message): the turn's last one is where Rewind and Fork resume a
    /// session (`--resume-session-at`, standalone audit G4).
    Entry(String),
    /// What the harness reports about its context window (G3): `{"used", "model"}` from a main
    /// assistant message, `{"windows": {model: {"window", "max_output"}}}` from Claude's result,
    /// `{"used", "window"}` from Codex's token usage, or `{"compacted": true}` when the harness
    /// compacted the conversation, with only what it reports of it (`compaction`).
    Context(Value),
    /// A piece of the main agent's reply while it is still being written (Claude Code's
    /// `stream_event` text deltas, with `--include-partial-messages`). Never stored: the
    /// finished words arrive as `Text`, which replaces it.
    TextDelta(String),
    /// A new text block of the main agent's reply begins: what was streaming before is done.
    TextBlockStart,
    /// Line was recognized structurally but carries no user-visible content.
    Ignored,
    /// What became of a message Overseer steered into a running Claude Code turn
    /// (`command_lifecycle`: queued, started, completed, cancelled, discarded, refused).
    SteerState { id: String, state: String },
    /// A Claude Code result: the client uuids its turn consumed (`user_message_uuids`) and the
    /// user sends still waiting in its queue (`queued_turn_count`; > 0 means another result).
    SteerConsumed { ids: Vec<String>, queued: u64 },
    /// Line not understood by this parser version; retained as raw output.
    Unparsed(String),
    /// The harness refused a request for the owner by itself, because its transport cannot ask
    /// (`opencode run` auto-rejects permissions): what it was and what to do (AC-337).
    Declined { text: String },
    /// A change to the agent's own plan or todo list, from the harness's typed plan channel
    /// (plan view, `crate::plan`).
    Plan(crate::plan::PlanOp),
}

pub struct LaunchReq<'a> {
    pub cwd: &'a Path,
    pub prompt: &'a str,
    /// The immutable text snapshot. Qualified adapters may deliver it through a
    /// native text-only instruction flag; it never grants environment or tools.
    pub mods: Option<&'a crate::mods::delivery::TurnMods>,
    pub model: Option<&'a str>,
    /// Reasoning effort for this turn (AC-60), validated by `check_turn_options`.
    pub effort: Option<&'a str>,
    pub sandbox: Option<&'a str>,
    pub profile_env: BTreeMap<String, String>,
    pub resume_session: Option<&'a str>,
    /// Rewind and Fork (standalone audit G4): resume `resume_session` only up to this message of
    /// its main conversation (Claude Code's `--resume-session-at`), and/or as a new session
    /// (`--fork-session`; Codex's `exec fork`), leaving the original session as it was.
    pub resume_at: Option<&'a str>,
    pub fork_session: bool,
    pub program_override: Option<&'a str>,
    pub args_override: Option<&'a [String]>,
    /// Extra harness arguments chosen for the task (e.g. `-c agents.max_depth=2`).
    pub extra_args: &'a [String],
    /// Permission / sandbox mode for this turn (AC-60).
    pub permission_mode: Option<&'a str>,
    /// Images attached to this turn's prompt (private files in the run folder).
    pub images: &'a [(String, PathBuf)],
    /// Swarm workers must not start unaccounted native subagents. This is
    /// daemon-owned launch metadata, never a caller-supplied target capability.
    pub swarm_worker: bool,
    /// The daemon's per-run Swarm tools over MCP (the proposed native
    /// director and worker path, `swarm.native_director`): daemon-owned
    /// launch metadata, like `swarm_worker`, never caller-supplied arguments.
    pub swarm_tools: Option<SwarmTools<'a>>,
    /// Overseer's own words for this launch (a briefing, guardrails), for a harness whose
    /// `system_preface` is true: delivered as system-prompt text, never as the owner's message.
    pub system_preface: Option<&'a str>,
}

/// Codex runs only on its app server: "codex" names the same harness.
pub fn canonical_harness(harness: &str) -> &str {
    if harness == "codex" { "codex-app" } else { harness }
}

/// Whether a harness takes Overseer's preface through its own system-prompt channel (Claude Code's
/// `--append-system-prompt`, the qualified per-turn channel Mods text uses). Any other harness gets
/// the preface ahead of the turn's message text, as Mods text does (B2).
pub fn system_preface(harness: &str) -> bool {
    harness == "claude"
}

/// A Swarm member's MCP configuration (a private file in the run's folder
/// naming `overseerd mcp` and the member's token) and the tools it may call.
#[derive(Clone, Copy)]
pub struct SwarmTools<'a> {
    pub config: &'a Path,
    pub allowed: &'a [String],
}

pub struct Launch {
    pub program: String,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    pub initial_stdin: Option<String>,
    pub close_stdin: bool,
    /// Codex app server: the configuration this agent's thread takes (`thread/start` `config`),
    /// which Codex merges exactly as its `-c` overrides (app-server config_manager.rs,
    /// load_with_cli_overrides). The account's process is shared, so nothing per agent goes on it.
    pub thread_config: Value,
}

impl Launch {
    /// The harness's own program: for the Codex app server, the Codex its account's host starts
    /// (the supervisor itself runs `overseerd codex-attach <codex> …`).
    pub fn harness_program(&self) -> &str {
        match self.args.first().map(String::as_str) {
            Some("codex-attach") => {
                let at = if self.args.get(3).map(String::as_str) == Some("--cwd") { 5 } else { 3 };
                self.args.get(at).map(String::as_str).unwrap_or(&self.program)
            }
            _ => &self.program,
        }
    }
}

pub enum InterruptPlan {
    Signal,
    StdinThenSignal(String),
}

/// This is a launch-time restriction, not live qualification under SWARM-17.
/// Generic is available only through the fixture API. Every native worker
/// transport disables its harness's unmanaged child-agent entry point.
pub fn swarm_worker_launch_supported(harness: &str) -> bool {
    // A test build may describe a harness as having no controlled worker route
    // (OVERSEER_TEST_SWARM_UNCONTROLLED_HARNESSES, comma-separated): it can only take harnesses
    // out of this set, never add one, so the refusal stays testable while every harness a target
    // may name has a route. Release builds ignore test hooks (test_hooks.rs).
    let uncontrolled = crate::test_hooks::var("OVERSEER_TEST_SWARM_UNCONTROLLED_HARNESSES").unwrap_or_default();
    if uncontrolled.split(',').any(|h| h == harness) {
        return false;
    }
    matches!(harness, "generic" | "claude" | "codex" | "codex-app" | "opencode")
}

/// Environment variables forwarded to harnesses. Everything else (notably API keys
/// and the parent agent's own session variables) is dropped.
const ENV_ALLOW: &[&str] = &["HOME", "USER", "LOGNAME", "SHELL", "PATH", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR"];

pub fn base_env(program: &str) -> BTreeMap<String, String> {
    let mut env = BTreeMap::new();
    for key in ENV_ALLOW {
        if let Ok(v) = std::env::var(key) {
            env.insert(key.to_string(), v);
        }
    }
    // Explicit passthrough for fixture harness configuration (never API keys).
    if let Ok(names) = std::env::var("OVERSEER_HARNESS_ENV_PASSTHROUGH") {
        for key in names.split(',').map(str::trim).filter(|k| !k.is_empty() && !forbidden_env(k)) {
            if let Ok(v) = std::env::var(key) {
                env.insert(key.to_string(), v);
            }
        }
    }
    let home = env.get("HOME").cloned().unwrap_or_default();
    let mut path: Vec<String> = Vec::new();
    if let Some(dir) = Path::new(program).parent().filter(|p| !p.as_os_str().is_empty()) {
        path.push(dir.display().to_string());
    }
    for extra in [format!("{home}/.local/bin"), format!("{home}/.opencode/bin"), "/opt/homebrew/bin".into(), "/usr/local/bin".into()] {
        path.push(extra);
    }
    if let Some(existing) = env.get("PATH") {
        path.extend(existing.split(':').map(str::to_string));
    }
    for base in ["/usr/bin", "/bin", "/usr/sbin", "/sbin"] {
        path.push(base.into());
    }
    let mut seen = std::collections::HashSet::new();
    path.retain(|p| seen.insert(p.clone()));
    env.insert("PATH".into(), path.join(":"));
    // A pinned tool never updates itself (harness_pins): the owner bumps pins by hand.
    if Path::new(program).starts_with(crate::harness_pins::root()) {
        env.insert("DISABLE_AUTOUPDATER".into(), "1".into());
        env.insert("OPENCODE_DISABLE_AUTOUPDATE".into(), "1".into());
        env.insert("AGY_CLI_DISABLE_AUTO_UPDATE".into(), "true".into());
    }
    env.insert("TERM".into(), "dumb".into());
    env.insert("NO_COLOR".into(), "1".into());
    // Nobody sits at a harness's terminal (AC-337): commands it runs must not open an editor or a
    // pager, or ask for a password on it, and wait forever. Git fails fast instead ("empty commit
    // message", "terminal prompts disabled"), and the agent sees why. A profile may set its own.
    for (key, value) in NON_INTERACTIVE {
        env.insert((*key).into(), (*value).into());
    }
    env
}

/// The environment that keeps a harness's commands from waiting on a terminal nobody watches.
pub const NON_INTERACTIVE: &[(&str, &str)] = &[
    ("GIT_EDITOR", "true"),
    ("GIT_PAGER", "cat"),
    ("PAGER", "cat"),
    ("GIT_TERMINAL_PROMPT", "0"),
    ("GH_PROMPT_DISABLED", "1"),
];

/// A login folder the daemon was given for its harnesses (`CLAUDE_CONFIG_DIR`, `CODEX_HOME` named in
/// OVERSEER_HARNESS_ENV_PASSTHROUGH and set), as a dev daemon with the owner's logins has (AC-221).
pub fn chosen_login_dir(key: &str) -> Option<String> {
    if key.is_empty() {
        return None;
    }
    let named = std::env::var("OVERSEER_HARNESS_ENV_PASSTHROUGH").ok()?.split(',').any(|k| k.trim() == key);
    std::env::var(key).ok().filter(|v| named && !v.is_empty())
}

/// Names that must never reach a harness even if a profile tries to set them.
pub fn forbidden_env(key: &str) -> bool {
    let k = key.to_ascii_uppercase();
    k.ends_with("_API_KEY") || k.starts_with("ANTHROPIC_") || k.starts_with("OPENAI_") || k == "CLAUDE_CODE_OAUTH_TOKEN" || k.ends_with("_ACCESS_TOKEN")
}

fn which(name: &str) -> Option<PathBuf> {
    let path = base_env("").get("PATH").cloned().unwrap_or_default();
    path.split(':').map(|d| Path::new(d).join(name)).find(|p| p.is_file())
}

/// Resolve the harness executable. An explicit `OVERSEER_<TOOL>_PATH` wins (tests and dev
/// daemons); otherwise Codex, Claude Code, OpenCode and Antigravity run only their pinned version from
/// Overseer's own folder (`harness_pins`), never the Mac's PATH or another app's bundle. A pinned
/// tool that is not installed yet is "not installed" while the daemon installs it.
pub fn resolve_program(harness: &str) -> Option<PathBuf> {
    if harness == crate::pi::HARNESS { return crate::pi::program(); }
    // codex-app is a transport of the Codex binary: it shares OVERSEER_CODEX_PATH.
    // opencode-serve is a transport of the OpenCode binary: it shares OVERSEER_OPENCODE_PATH.
    let family = match harness {
        "codex-app" => "codex",
        "opencode-serve" => "opencode",
        h => h,
    };
    let env_key = format!("OVERSEER_{}_PATH", family.to_ascii_uppercase());
    if let Ok(p) = std::env::var(&env_key) {
        // An explicit path wins, and never falls back to PATH; a missing file is "not installed".
        let p = PathBuf::from(p);
        return p.is_file().then_some(p);
    }
    if let Some(tool) = crate::harness_pins::tool_for(harness) {
        let program = crate::harness_pins::installed(tool);
        if program.is_none() {
            crate::harness_pins::wanted(tool);
        }
        return program;
    }
    match harness {
        // Not pinned yet (no Gemini for now): the Mac's own.
        "gemini" => which("gemini"),
        _ => None,
    }
}

/// Probes (versions, login status) never run inside a user's repository.
pub fn neutral_dir() -> PathBuf {
    let dir = crate::paths::data_dir().join("tmp");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// The environment of a version probe: the harness's base environment, but every folder a harness
/// writes on start (Codex makes `$CODEX_HOME/tmp/arg0` even for `--version`) is Overseer's own
/// probe folder, never the owner's `~/.codex`, `~/.claude` or XDG folders.
pub fn probe_env(program: &str) -> BTreeMap<String, String> {
    let mut env = base_env(program);
    let home = neutral_dir().join("probe-home");
    let _ = crate::paths::ensure_private_dir(&home);
    let home = home.display().to_string();
    for key in ["HOME", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"] {
        env.insert(key.into(), home.clone());
    }
    env
}

pub fn version_of(program: &Path) -> Option<String> {
    version::first_line(program, std::time::Duration::from_secs(15))
}

pub fn capabilities(harness: &str) -> Value {
    if harness == crate::pi::HARNESS {
        let version = crate::pi::program().as_ref().map(|_| pi_rpc::VERSION);
        return capabilities_for(harness, version);
    }
    let version = resolve_program(harness).as_deref().and_then(version_of);
    capabilities_for(harness, version.as_deref())
}

pub fn capabilities_for(harness: &str, version: Option<&str>) -> Value {
    let mut capabilities = match harness {
        "codex-app" => json!({
            "transport": "codex app-server (JSON-RPC over stdio)",
            "launch": "supported", "output": "supported", "follow_up": "supported (thread/resume + turn/start)",
            "interrupt": "supported (turn/interrupt, then SIGINT)", "resume": "supported",
            "approvals": "supported (command/file-change approval requests answered Allow/Deny in Overseer; never auto-approved)",
            "file_activity": "supported (fileChange items)", "children": "supported (collabAgentToolCall spawnAgent/wait)",
            "usage": "supported (thread/tokenUsage/updated)", "quota": "supported (typed codexErrorInfo; account/rateLimits/updated when the server sends it)",
            "model": "supported (at start)", "effort": "supported (turn/start effort, per turn)", "permission_mode": "supported (approval policy at start; read-only or workspace-write per turn)", "images": "supported (turn/start localImage)",
            "process": "one app server per account; each agent is a thread in it",
            "account_login": "ChatGPT account via codex login (CODEX_HOME per profile)",
            "verification": "live-verified on macOS: approvals Allow/Deny/Interrupt with one ChatGPT account (codex 0.155)"
        }),
        "claude" => json!({
            "transport": "claude -p stream-json (stdin/stdout)",
            "launch": "supported", "output": "supported", "follow_up": "supported (--resume <session>)",
            "interrupt": "supported (control_request interrupt, then SIGINT)", "resume": "supported",
            "approvals": "supported (--permission-prompt-tool stdio)", "file_activity": "supported (Write/Edit tool inputs)",
            "children": "supported (Agent/Task tool_use ids, parent_tool_use_id nesting, system task_* events)",
            "usage": "supported (result usage)", "quota": "supported (typed api_error / error / api_error_status, rate_limit_event)",
            "model": "supported (--model, per turn)", "effort": "supported (--effort, per turn)", "permission_mode": "supported (--permission-mode: acceptEdits, plan, auto, manual)", "images": "supported (stream-json image blocks)",
            "account_login": "Claude.ai account via claude auth login (CLAUDE_CONFIG_DIR per profile)",
            "verification": "live-verified on macOS with a claude.ai account (Claude Code 2.1.246): edit, permissions, nested subagents, follow-up, interrupt"
        }),
        "opencode" => json!({
            "transport": "opencode run --format json (one process per turn)",
            "launch": "supported", "output": "supported", "follow_up": "supported (--session <id>)",
            "interrupt": "supported (SIGINT)", "resume": "supported",
            "approvals": "unknown", "file_activity": "supported (edit/write tool parts)",
            "children": "partial (task tool parts expose child session ids when present)", "usage": "supported (step_finish tokens)",
            "model": "supported (-m, per turn)", "effort": "unsupported", "permission_mode": "unsupported", "images": "unsupported",
            "quota": "not applicable (local models only)", "account_login": "none: local models only; no cloud provider",
            "verification": "verified through the real OpenCode runtime with a mock provider and with local Ollama models"
        }),
        "opencode-serve" => json!({
            "transport": "opencode serve (HTTP and an event stream on loopback, through overseerd opencode-bridge; one process per turn)",
            "launch": "supported", "output": "supported", "follow_up": "supported (the same session, continued by a new server)",
            "interrupt": "supported (POST /session/{id}/abort, then SIGINT)", "resume": "supported",
            "approvals": "supported (permission.asked events answered Allow once or Deny in Overseer; never remembered)",
            "file_activity": "supported (edit/write tool parts)", "children": "supported (session.created with a parent; child output on the same stream)",
            "usage": "supported (tokens per assistant message; cost 0 for local models)", "quota": "not applicable (local model)",
            "model": "supported (a local Ollama tag, per turn)", "effort": "unsupported", "permission_mode": "supported (plan, manual, acceptEdits, auto as session rules)", "images": "unsupported",
            "account_login": "none: Overseer's own OpenCode profile with the local Ollama provider only",
            "verification": "transport verified by the AC-139 spike with OpenCode 1.15.13 and a local model"
        }),
        crate::pi::HARNESS => crate::pi::capabilities(),
        "gemini" => json!({
            "transport": "gemini --acp (Agent Client Protocol over stdio, through overseerd gemini-bridge; one process per turn)",
            "launch": "supported", "output": "supported (session/update message chunks, tool calls)", "follow_up": "supported (session/load of the same session)",
            "interrupt": "supported (session/cancel, then SIGINT)", "resume": "supported (session/load)",
            "approvals": "supported (session/request_permission answered Allow once, Allow for this session or Reject in Overseer)",
            "file_activity": "supported (edit tool calls with diffs)", "children": "unsupported",
            "usage": "supported (prompt result usage; context from usage_update)", "quota": "partial (429 and RESOURCE_EXHAUSTED errors)",
            "model": "supported (--model, per turn)", "effort": "unsupported", "permission_mode": "supported (plan, manual, acceptEdits; auto runs as acceptEdits; never yolo)", "images": "unsupported",
            "account_login": "Gemini Code Assist (Sign in with Google) or Vertex AI, via gemini in the profile's own GEMINI_CLI_HOME",
            "verification": "protocol tests with a synthetic ACP agent (fixtures/gemini-acp); no live Gemini account verified"
        }),
        "antigravity" => crate::antigravity::capabilities(),
        _ => json!({
            "transport": "generic process (stdin/stdout)", "launch": "supported", "output": "supported (raw lines)",
            "follow_up": "supported (writes a line to stdin)", "interrupt": "supported (SIGINT)", "resume": "unsupported",
            "approvals": "unknown", "file_activity": "unknown (filesystem only)", "children": "unknown", "usage": "unknown", "quota": "unknown",
            "model": "not applicable", "effort": "not applicable", "permission_mode": "not applicable", "images": "not applicable",
            "account_login": "not applicable",
            "verification": "protocol tests with fixture executables"
        }),
    };
    if let Some(version) = version {
        capabilities["installed_version"] = json!(version);
    }
    match harness {
        "codex-app" => {
            let protocol = match version {
                Some("codex-cli 0.158.0") => Some("codex-0.158"),
                Some("codex-cli 0.164.0-alpha.11.1") => Some("codex-0.164.0-alpha.11.1"),
                Some("codex-cli 0.165.0-alpha.1.2") => Some("codex-0.165.0-alpha.1.2"),
                Some("codex-cli 0.174.0") => Some("codex-0.174.0"),
                Some("codex-cli 0.177.4") => Some("codex-0.177.4"),
                _ => None,
            };
            capabilities["native_pending_requests"] = json!(protocol.map_or_else(
                || "unqualified for this exact installed version".to_string(),
                |protocol| format!("qualified typed codec ({protocol})"),
            ));
            capabilities["external_authorization"] = json!(if protocol.is_some() {
                "qualified URL handoff; opening stays pending until native resolution"
            } else {
                "unqualified for this exact installed version"
            });
            capabilities["browser"] = json!("no built-in Codex CLI/IDE browser; configured browser MCP remains unqualified");
            if matches!(version, Some("codex-cli 0.164.0-alpha.11.1" | "codex-cli 0.165.0-alpha.1.2")) {
                capabilities["verification"] = json!("schema-qualified against the exact ChatGPT-bundled Codex; native provider/browser outcome remains unverified");
            }
            if matches!(version, Some("codex-cli 0.174.0" | "codex-cli 0.177.4")) {
                capabilities["verification"] = json!("schema-qualified against the pinned npm Codex's generated app-server schema; native provider/browser outcome remains unverified");
            }
        }
        "claude" => {
            let protocol = match version {
                Some("2.1.288 (Claude Code)") => Some("claude-2.1.288"),
                Some("2.1.306 (Claude Code)") => Some("claude-2.1.306"),
                Some("2.1.311 (Claude Code)") => Some("claude-2.1.311"),
                Some("2.1.332 (Claude Code)") => Some("claude-2.1.332"),
                _ => None,
            };
            capabilities["native_pending_requests"] = json!(protocol.map_or_else(
                || "unqualified for this exact installed version".to_string(),
                |protocol| format!("qualified typed codec ({protocol})"),
            ));
            capabilities["external_authorization"] = json!(if protocol.is_some() {
                "qualified URL handoff; opening stays pending until native resolution"
            } else {
                "unqualified for this exact installed version"
            });
            capabilities["browser"] = json!("Claude in Chrome is installed-capable but site permission, navigation, screenshots and tab isolation remain unqualified");
            if matches!(version, Some("2.1.306 (Claude Code)" | "2.1.311 (Claude Code)" | "2.1.332 (Claude Code)")) {
                capabilities["verification"] = json!("isolated localhost transport-qualified for typed approval; native Claude in Chrome/provider outcome remains unverified");
            }
        }
        _ => {}
    }
    // A message typed while the agent works (crate::steer): into the running turn, or after it.
    capabilities["steer"] = json!(match crate::steer::plan(harness, version) {
        crate::steer::Plan::Claude => "supported (a stream-json user message, folded into the running turn)".to_string(),
        crate::steer::Plan::CodexApp => "supported (turn/steer into the active turn)".to_string(),
        crate::steer::Plan::Queue(why) => format!("unsupported ({why}): queued for after the turn"),
    });
    capabilities
}

pub fn validate_effort(harness: &str, effort: Option<&str>) -> Result<()> {
    let Some(value) = effort else { return Ok(()); };
    if harness == "generic" {
        bail!("generic harness does not expose a reasoning effort");
    }
    if value.is_empty() || value.len() > 32 || !value.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_') {
        bail!("effort must be a short lowercase variant name");
    }
    Ok(())
}

/// The launch switch a turn's built-in "your settings" mod asks for when it is off: only the
/// exact routes the daemon qualified, read from the turn's immutable snapshot.
fn user_settings_off(mods: Option<&crate::mods::delivery::TurnMods>) -> Option<&'static str> {
    let row = &mods?.saved["plan"]["user_settings"];
    if row["enabled"] != false {
        return None;
    }
    [crate::mods::builtin::CLAUDE_OFF, crate::mods::builtin::CODEX_OFF]
        .into_iter()
        .find(|route| row["off_route"] == *route)
}

pub fn launch(harness: &str, req: &LaunchReq) -> Result<Launch> {
    if harness == crate::pi::HARNESS { return crate::pi::launch(req); }
    // The turn's Mods text, apart from the message: the daemon already put it ahead of the message
    // for a harness without an instructions channel; Claude Code takes it here.
    let mod_text = req.mods.map(|mods| mods.text()).transpose()?;
    validate_effort(harness, req.effort)?;
    if req.swarm_worker {
        if !req.extra_args.is_empty() {
            bail!("Swarm worker cannot override native delegation controls");
        }
        if !swarm_worker_launch_supported(harness) {
            bail!("Swarm worker native delegation is not controlled for {harness}");
        }
    }
    if req.swarm_tools.is_some() {
        // Claude, Codex and OpenCode have the MCP configuration and delegation controls
        // this path relies on. Role authorization remains token-bound server-side.
        if !matches!(harness, "claude" | "codex-app" | "opencode") {
            bail!("Swarm tools over MCP are not supported for {harness}");
        }
        if !req.extra_args.is_empty() {
            bail!("a Swarm member cannot override its tools with extra arguments");
        }
    }
    let program = match req.program_override {
        Some(p) => PathBuf::from(p),
        None => resolve_program(harness).ok_or_else(|| anyhow::anyhow!("{harness} executable not found"))?,
    };
    let program_str = program.display().to_string();
    let mut env = base_env(&program_str);
    for (k, v) in &req.profile_env {
        if forbidden_env(k) {
            bail!("profile environment may not set {k}");
        }
        env.insert(k.clone(), v.clone());
    }
    let model = req.model.filter(|m| !m.is_empty());
    let effort = req.effort;
    let transform = req.mods.and_then(|mods| mods.saved.get("transform_private"));
    for a in req.extra_args {
        let lower = a.to_ascii_lowercase();
        if lower.contains("api-key") || lower.contains("api_key") || lower.contains("access-token") {
            bail!("extra harness argument {a} is not allowed (no API keys or tokens)");
        }
    }
    let mut thread_config = Value::Null;
    let (mut args, initial_stdin, close_stdin) = match harness {
        "codex-app" => {
            let init = json!({"id": "ovs-init", "method": "initialize", "params": {"clientInfo": {"name": "overseer", "title": "Overseer", "version": env!("CARGO_PKG_VERSION")}, "capabilities": null}});
            let initialized = json!({"method": "initialized"});
            let (mut config, process_args) = codex_thread_overrides(req.extra_args)?;
            if req.swarm_worker || req.swarm_tools.is_some() {
                // Codex's `--disable multi_agent` is the override features.multi_agent=false.
                config.insert("features.multi_agent".into(), json!(false));
            }
            if let Some(tools) = req.swarm_tools {
                let body: Value = serde_json::from_slice(&std::fs::read(tools.config)?)?;
                let server = &body["mcpServers"]["overseer"];
                let command = server["command"].as_str().ok_or_else(|| anyhow::anyhow!("Swarm MCP command is missing"))?;
                let command_args = server["args"].as_array().ok_or_else(|| anyhow::anyhow!("Swarm MCP arguments are missing"))?;
                config.insert("mcp_servers.overseer.command".into(), json!(command));
                config.insert("mcp_servers.overseer.args".into(), json!(command_args));
                config.insert("mcp_servers.overseer.required".into(), json!(true));
                for tool in tools.allowed {
                    let name = tool.strip_prefix("mcp__overseer__").unwrap_or(tool);
                    config.insert(format!("mcp_servers.overseer.tools.{name}.approval_mode"), json!("approve"));
                }
            }
            thread_config = Value::Object(config);
            // The run's supervisor starts this agent's connection to its account's one server.
            let mut codex_args = vec!["app-server".to_string()];
            codex_args.extend(process_args);
            let settings_off = user_settings_off(req.mods) == Some(crate::mods::builtin::CODEX_OFF);
            let args = crate::codex_host::attach_args_with(&program_str, &codex_args, None, settings_off);
            (args, Some(format!("{init}\n{initialized}\n")), false)
        }
        "claude" => {
            let mut args: Vec<String> = ["-p", "--output-format", "stream-json", "--input-format", "stream-json", "--verbose", "--permission-prompt-tool", "stdio"]
                .iter()
                .map(|s| s.to_string())
                .collect();
            if let Some(mods) = req.mods {
                // Your own settings are dropped only by their built-in mod being off, never by
                // another mod. The owner's explicit setting-sources launch choice still wins.
                if user_settings_off(req.mods) == Some(crate::mods::builtin::CLAUDE_OFF) && !req.extra_args.iter().any(|arg| {
                    arg == "--setting-sources" || arg.starts_with("--setting-sources=")
                }) {
                    args.extend(["--setting-sources".into(), "project,local".into()]);
                }
                args.extend(crate::mods::skills::claude_args(&mods.saved)?);
            }
            if let Some(m) = model {
                args.extend(["--model".into(), m.into()]);
            }
            if let Some(level) = effort {
                args.extend(["--effort".into(), level.into()]);
            }
            if let Some(session) = req.resume_session {
                args.extend(["--resume".into(), session.into()]);
                if let Some(at) = req.resume_at {
                    args.extend(["--resume-session-at".into(), at.into()]);
                }
                if req.fork_session {
                    args.push("--fork-session".into());
                }
            }
            if let Some(guidance) = mod_text.filter(|g| !g.is_empty()) {
                args.extend([
                    "--append-system-prompt".into(),
                    guidance.into(),
                    "--system-prompt-snapshot".into(),
                    "off".into(),
                ]);
            }
            let prompt = req.prompt;
            // Overseer's preface joins any Mods guidance in the one appended system prompt.
            if let Some(preface) = req.system_preface.filter(|p| !p.is_empty()) {
                match args.iter().position(|arg| arg == "--append-system-prompt") {
                    Some(at) => { let joined = format!("{}\n\n{preface}", args[at + 1]); args[at + 1] = joined; }
                    None => args.extend(["--append-system-prompt".into(), preface.into()]),
                }
            }
            if let Some(mode) = req.permission_mode {
                // Overseer's Ask first is Claude Code's `default` (AC-328).
                let mode = if harness == "claude" { crate::overseer::modes::claude_flag(mode) } else { mode };
                args.extend(["--permission-mode".into(), mode.into()]);
            }
            if req.swarm_worker || req.swarm_tools.is_some() {
                // A Claude audit member keeps only read-oriented built-ins and
                // Overseer's bounded MCP tools; mutation/network tools are denied.
                let mut denied = vec!["Agent", "Task"];
                if harness == "claude"
                    && req.permission_mode == crate::swarm::audit::permission_mode("claude") {
                    denied.extend(crate::swarm::audit::MUTATION_TOOLS);
                }
                args.extend(["--disallowedTools".into(), denied.join(",")]);
            }
            if let Some(tools) = req.swarm_tools {
                args.extend(["--mcp-config".into(), tools.config.display().to_string(),
                    "--strict-mcp-config".into(), "--allowedTools".into(), tools.allowed.join(",")]);
            }
            let content = if req.images.is_empty() {
                json!(prompt)
            } else {
                use base64::Engine;
                let mut parts = vec![json!({"type": "text", "text": prompt})];
                for (mime, path) in req.images {
                    let data = base64::engine::general_purpose::STANDARD.encode(std::fs::read(path)?);
                    parts.push(json!({"type": "image", "source": {"type": "base64", "media_type": mime, "data": data}}));
                }
                json!(parts)
            };
            let msg = json!({"type": "user", "message": {"role": "user", "content": content}});
            (args, Some(format!("{msg}\n")), false)
        }
        "opencode" => {
            if let Some(mods) = req.mods {
                crate::mods::skills::opencode_env(&mods.saved, &program, req.cwd, &mut env)?;
            }
            if let Some(transform) = transform {
                let plugin=transform["opencode_plugin"].as_str().ok_or_else(||anyhow::anyhow!("result plugin is incomplete"))?;
                let mut inline=env.get("OPENCODE_CONFIG_CONTENT").map(|text|serde_json::from_str::<Value>(text)).transpose()?.unwrap_or_else(||json!({}));
                if inline["plugin"].as_array().is_some_and(|plugins|!plugins.is_empty()) { bail!("result transformation conflicts with another OpenCode output plugin"); }
                inline["plugin"]=json!([plugin]); env.insert("OPENCODE_CONFIG_CONTENT".into(),inline.to_string());
            }
            if let Some(tools) = req.swarm_tools {
                let body: Value = serde_json::from_slice(&std::fs::read(tools.config)?)?;
                let server = &body["mcpServers"]["overseer"];
                let command = server["command"].as_str().ok_or_else(||anyhow::anyhow!("Swarm MCP command is missing"))?;
                let command_args = server["args"].as_array().ok_or_else(||anyhow::anyhow!("Swarm MCP arguments are missing"))?;
                let mut inline=env.get("OPENCODE_CONFIG_CONTENT").map(|text|serde_json::from_str::<Value>(text)).transpose()?.unwrap_or_else(||json!({}));
                inline["$schema"] = json!("https://opencode.ai/config.json");
                inline["mcp"]["overseer"] = json!({"type":"local",
                    "command":std::iter::once(json!(command)).chain(command_args.iter().cloned()).collect::<Vec<_>>(),
                    "enabled":true});
                // OpenCode's task tool is its native subagent entry point. The
                // daemon remains the only admission authority for Swarm work.
                inline["tools"]["task"] = json!(false);
                env.insert("OPENCODE_CONFIG_CONTENT".into(),inline.to_string());
            }
            if req.swarm_worker {
                let mut inline=env.get("OPENCODE_CONFIG_CONTENT").map(|text|serde_json::from_str::<Value>(text)).transpose()?.unwrap_or_else(||json!({}));
                inline["$schema"] = json!("https://opencode.ai/config.json");
                inline["tools"]["task"] = json!(false);
                env.insert("OPENCODE_CONFIG_CONTENT".into(),inline.to_string());
            }
            {
                // `opencode run` answers no question (it has no reply path for `question.asked`), so
                // its question tool would leave the session waiting forever (AC-337): denied, the
                // model is told at once and goes on, as opencode-serve's modes already do.
                let mut inline=env.get("OPENCODE_CONFIG_CONTENT").map(|text|serde_json::from_str::<Value>(text)).transpose()?.unwrap_or_else(||json!({}));
                if !inline["permission"].is_string() && inline["permission"].get("question").is_none() {
                    inline["permission"]["question"] = json!("deny");
                    env.insert("OPENCODE_CONFIG_CONTENT".into(),inline.to_string());
                }
            }
            let mut args = vec!["run".to_string(), "--format".into(), "json".into()];
            if let Some(m) = model.or_else(|| opencode_arg(req.extra_args, &["-m", "--model"])) {
                if let Some(provider) = opencode_cloud_provider(m) {
                    bail!("{OPENCODE_LOCAL_ONLY} ({provider} is a cloud provider)");
                }
                if model.is_some() {
                    args.extend(["-m".into(), m.into()]);
                }
            } else {
                // No model: the one OpenCode's own resolved configuration names for this turn, read
                // with this launch's environment and folder, checked like a chosen one, and passed
                // on, so the turn runs on exactly the model checked here.
                let agent = opencode_arg(req.extra_args, &["--agent"]);
                let m = opencode_configured_model(&program, &env, req.cwd, agent)?;
                if let Some(provider) = opencode_cloud_provider(&m) {
                    bail!("{OPENCODE_LOCAL_ONLY}: this task has no model, and the default model of its OpenCode configuration, {m}, is on {provider}, a cloud provider. Choose a local model for the task");
                }
                args.extend(["-m".into(), m]);
            }
            if let Some(level) = effort.filter(|level| *level != "default") {
                args.extend(["--variant".into(), level.into()]);
            }
            if let Some(session) = req.resume_session {
                args.extend(["--session".into(), session.into()]);
            }
            args.push("--".into());
            args.push(req.prompt.to_string());
            (args, None, true)
        }
        "opencode-serve" => {
            if let Some(mods) = req.mods {
                crate::mods::skills::opencode_env(&mods.saved, &program, req.cwd, &mut env)?;
            }
            if let Some(transform) = transform {
                let plugin=transform["opencode_plugin"].as_str().ok_or_else(||anyhow::anyhow!("result plugin is incomplete"))?;
                let mut inline=env.get("OPENCODE_CONFIG_CONTENT").map(|text|serde_json::from_str::<Value>(text)).transpose()?.unwrap_or_else(||json!({}));
                if inline["plugin"].as_array().is_some_and(|plugins|!plugins.is_empty()) { bail!("result transformation conflicts with another OpenCode output plugin"); }
                inline["plugin"]=json!([plugin]); env.insert("OPENCODE_CONFIG_CONTENT".into(),inline.to_string());
            }
            let title: String = req.prompt.lines().next().unwrap_or_default().chars().take(60).collect();
            let (_, args, start) = crate::opencode_bridge::launch_parts(&program, req.prompt, model, req.permission_mode, req.resume_session, &title)?;
            (args, Some(start), false)
        }
        "gemini" => {
            if req.resume_at.is_some() || req.fork_session {
                bail!("gemini cannot continue a session from an earlier message or as a copy");
            }
            if !req.images.is_empty() {
                bail!("gemini does not take image attachments in Overseer");
            }
            // Bypass never reaches Gemini, from any source (the bridge checks again).
            if let Some(a) = req.extra_args.iter().find(|a| crate::gemini_bridge::forbidden_arg(a)) {
                bail!("the Gemini argument {a} is not allowed: Overseer sets Gemini's approval mode itself, and never bypass");
            }
            let (_, args, start) = crate::gemini_bridge::launch_parts(&program, req.prompt, model, req.permission_mode, req.resume_session)?;
            (args, Some(start), false)
        }
        "antigravity" => {
            if req.resume_at.is_some() || req.fork_session {
                bail!("antigravity cannot continue a conversation from an earlier message or as a copy");
            }
            if let Some(a) = req.extra_args.iter().find(|a| crate::antigravity::forbidden_arg(a)) {
                bail!("the Antigravity argument {a} is not allowed: Overseer sets the protocol, conversation and mode itself, and never bypass");
            }
            // An added account's keychain is locked after a restart of the Mac.
            let real_home = std::env::var("HOME").unwrap_or_default();
            if let Some(account) = crate::antigravity::AccountHome::of_env(&req.profile_env, &real_home) {
                account.unlock()?;
            }
            let roots = match req.mods { Some(mods) => crate::mods::skills::antigravity_roots(&mods.saved)?, None => Vec::new() };
            let (_, args, start) = crate::gemini_bridge::agy_launch_parts(&program, req.prompt, model, effort, req.permission_mode, req.resume_session, req.images, &roots)?;
            (args, Some(start), false)
        }
        "generic" => {
            let args = req.args_override.map(|a| a.to_vec()).unwrap_or_default();
            let stdin = if req.prompt.is_empty() { None } else { Some(format!("{}\n", req.prompt)) };
            (args, stdin, false)
        }
        other => bail!("unknown harness {other}"),
    };
    if !req.extra_args.is_empty() && harness != "generic" && harness != "codex-app" {
        // Options go before the positional prompt separator where one exists.
        let at = args.iter().position(|a| a == "--").unwrap_or(args.len());
        let extra: Vec<String> = req.extra_args.to_vec();
        args.splice(at..at, extra);
    }
    // The opencode-serve harness runs `overseerd opencode-bridge`, which starts OpenCode itself.
    // The gemini harness runs `overseerd gemini-bridge`, which starts `gemini --acp` itself.
    let program_str = if matches!(harness, "opencode-serve" | "gemini" | "antigravity" | "codex-app") { std::env::current_exe()?.display().to_string() } else { program_str };
    Ok(Launch { program: program_str, args, env, initial_stdin, close_stdin, thread_config })
}

/// Codex command-line settings as the thread configuration the app server takes instead: `-c k=v`
/// (a TOML value, else the text itself, as Codex's own override parser reads it), `--enable` /
/// `--disable` a feature, and `--oss [--local-provider P]` (the local model provider). Anything
/// else stays an argument of the account's process.
pub fn codex_thread_overrides(args: &[String]) -> Result<(serde_json::Map<String, Value>, Vec<String>)> {
    let mut config = serde_json::Map::new();
    let mut rest = Vec::new();
    let mut oss = false;
    let mut provider: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        let next = args.get(i + 1);
        match arg {
            "-c" | "--config" => {
                let pair = next.ok_or_else(|| anyhow::anyhow!("{arg} needs key=value"))?;
                let (key, raw) = pair.split_once('=').ok_or_else(|| anyhow::anyhow!("{arg} needs key=value"))?;
                let value = toml::from_str::<toml::Table>(&format!("v = {raw}")).ok()
                    .and_then(|mut table| table.remove("v"))
                    .map(serde_json::to_value).transpose()?
                    .unwrap_or_else(|| json!(raw));
                config.insert(key.trim().to_string(), value);
                i += 2;
            }
            "--enable" | "--disable" => {
                let feature = next.ok_or_else(|| anyhow::anyhow!("{arg} needs a feature"))?;
                config.insert(format!("features.{feature}"), json!(arg == "--enable"));
                i += 2;
            }
            "--oss" => { oss = true; i += 1; }
            "--local-provider" => {
                provider = Some(next.ok_or_else(|| anyhow::anyhow!("--local-provider needs a provider"))?.clone());
                i += 2;
            }
            _ => { rest.push(args[i].clone()); i += 1; }
        }
    }
    if oss {
        config.insert("model_provider".into(), json!(provider.unwrap_or_else(|| "ollama".into())));
    }
    Ok((config, rest))
}

/// The reasoning efforts Claude Code takes, whatever the model: the levels its pinned version
/// documents (code.claude.com/docs/en/model-config). Codex has no such list: each of its models
/// reports its own (`model/list`).
pub const CLAUDE_EFFORTS: &[&str] = &["low", "medium", "high", "xhigh", "max"];

/// Which turn options a harness accepts (AC-60); anything else is refused with a clear reason.
pub fn check_turn_options(harness: &str, effort: Option<&str>, mode: Option<&str>, images: usize) -> Result<()> {
    let harness = canonical_harness(harness);
    if harness == "codex-app" {
        validate_effort(harness, effort)?;
        // A turn's own sandbox (turn/start sandboxPolicy); its approval policy is the thread's.
        if let Some(m) = mode.filter(|m| !matches!(*m, "read-only" | "workspace-write")) {
            bail!("codex-app does not take permission mode {m:?} per turn (choose read-only or workspace-write)");
        }
        let _ = images; // turn/start takes localImage input
        return Ok(());
    }
    let (efforts, modes, can_images): (&[&str], &[&str], bool) = match harness {
        "claude" => (CLAUDE_EFFORTS, &["acceptEdits", "plan", "auto", "manual"], true),
        "opencode-serve" => (&[], crate::opencode_bridge::MODES, false),
        crate::pi::HARNESS => (&[], crate::pi::MODES, false),
        "gemini" => (&[], crate::gemini_bridge::MODES, false),
        "antigravity" => (&[], crate::antigravity::MODES, true),
        _ => (&[], &[], false),
    };
    // Antigravity's efforts are the thought levels agy offers the session, checked by the bridge
    // against that offer (gemini_bridge::agy_offers); here only their shape.
    if harness == "antigravity" {
        if let Some(e) = effort.filter(|e| e.is_empty() || e.len() > 16 || !e.bytes().all(|b| b.is_ascii_lowercase())) {
            bail!("antigravity does not take reasoning effort {e:?}");
        }
    } else if let Some(e) = effort {
        if !efforts.contains(&e) {
            bail!("{harness} does not take reasoning effort {e:?}{}", if efforts.is_empty() { String::new() } else { format!(" (choose {})", efforts.join(", ")) });
        }
    }
    if let Some(m) = mode {
        if !modes.contains(&m) {
            bail!("{harness} does not take permission mode {m:?}{}", if modes.is_empty() { String::new() } else { format!(" (choose {})", modes.join(", ")) });
        }
    }
    if images > 0 && !can_images {
        bail!("{harness} does not take image attachments");
    }
    Ok(())
}

pub fn interrupt_plan(harness: &str) -> InterruptPlan {
    match harness {
        "opencode-serve" => InterruptPlan::StdinThenSignal(crate::opencode_bridge::abort_line()),
        crate::pi::HARNESS => InterruptPlan::StdinThenSignal(crate::pi::abort_line()),
        "gemini" | "antigravity" => InterruptPlan::StdinThenSignal(crate::gemini_bridge::abort_line()),
        "claude" => InterruptPlan::StdinThenSignal(format!("{}\n", json!({"type": "control_request", "request_id": format!("overseer-int-{}", uuid::Uuid::new_v4().simple()), "request": {"subtype": "interrupt"}}))),
        _ => InterruptPlan::Signal,
    }
}

/// Follow-ups either go to a live process's stdin or start a resumed process.
pub fn follow_up_via_stdin(harness: &str, prompt: &str) -> Option<String> {
    match harness {
        "generic" => Some(format!("{prompt}\n")),
        _ => None,
    }
}

/// Claude Code's permission suggestions (`permission_suggestions` on `can_use_tool`) as an
/// Always allow offer: the rules it would add, named the way Claude Code writes them
/// ("Bash(npm test:*)"), and where they would be kept ("this session").
pub fn claude_always(suggestions: &Value) -> Option<Value> {
    let list = suggestions.as_array().filter(|l| !l.is_empty())?;
    let mut rules = Vec::new();
    let mut places = Vec::new();
    for s in list {
        for r in s["rules"].as_array().into_iter().flatten() {
            let tool = r["toolName"].as_str().unwrap_or_default();
            if tool.is_empty() { continue; }
            rules.push(match r["ruleContent"].as_str().filter(|c| !c.is_empty()) { Some(c) => format!("{tool}({c})"), None => tool.to_string() });
        }
        if s["type"] == "setMode" { if let Some(m) = s["mode"].as_str() { rules.push(format!("mode {m}")); } }
        if let Some(d) = s["destination"].as_str() { let d = match d { "session" => "this session", "localSettings" => "this project (local settings)", "projectSettings" => "this project", "userSettings" => "every project", other => other }; if !places.contains(&d) { places.push(d); } }
    }
    let what = if rules.is_empty() { "what Claude Code suggests".to_string() } else { rules.join(", ") };
    let label = if places.is_empty() { what } else { format!("{what} · {}", places.join(", ")) };
    Some(json!({"label": label, "suggestions": suggestions}))
}

/// Durable native grant identity. Labels are presentation, never permission authority.
/// The digest includes private daemon ownership and the exact native descriptor; neither
/// credentials in that descriptor nor native session IDs are copied into the public event.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeSessionGrant {
    pub v: u8,
    pub harness: String,
    pub family: String,
    pub scope: String,
    pub digest: String,
    pub host_replay_qualified: bool,
}

#[derive(Clone, Copy)]
pub struct NativeGrantContext<'a> {
    pub harness: &'a str,
    pub run_id: &'a str,
    pub native_id: Option<&'a str>,
    pub process_generation: i64,
}

/// Only a completely recognized, tool-wide session rule can be replayed by the host.
/// Patterned rules and other updates still go to the native harness on an owner answer;
/// their matching semantics are not qualified for host replay.
fn claude_session_rule_replay_qualified(tool: &str, suggestions: &Value) -> bool {
    let Some(list) = suggestions.as_array().filter(|list| !list.is_empty()) else { return false };
    !tool.is_empty() && list.iter().all(|suggestion| {
        let Some(object) = suggestion.as_object() else { return false };
        if object.len() != 4 || suggestion["type"] != "addRules"
            || suggestion["behavior"] != "allow" || suggestion["destination"] != "session" {
            return false;
        }
        suggestion["rules"].as_array().filter(|rules| !rules.is_empty()).is_some_and(|rules| {
            rules.iter().all(|rule| rule.as_object().is_some_and(|object| {
                object.len() == 1 && rule["toolName"].as_str() == Some(tool)
            }))
        })
    })
}

fn canonical_grant_value(value: &Value) -> Value {
    match value {
        Value::Object(object) => {
            let mut entries: Vec<_> = object.iter().collect();
            entries.sort_unstable_by(|(a, _), (b, _)| a.cmp(b));
            Value::Object(entries.into_iter().map(|(key, value)|
                (key.clone(), canonical_grant_value(value))).collect())
        }
        Value::Array(array) => Value::Array(array.iter().map(canonical_grant_value).collect()),
        other => other.clone(),
    }
}

/// Context comes from the daemon's stored Run, never request input or a surface parameter.
/// Codex's acceptForSession cache remains native-owned: another native ask is still pending
/// until that cache identity/scope is qualified, even if the command appears identical.
pub fn native_session_grant(context: &NativeGrantContext<'_>, tool: &str, input: &Value,
    offer: &Value) -> Option<NativeSessionGrant> {
    use sha2::{Digest, Sha256};
    let native_id = context.native_id.filter(|id| !id.is_empty())?;
    if context.run_id.is_empty() || context.process_generation <= 0 { return None }
    let (family, descriptor, host_replay_qualified) = match context.harness {
        "claude" => ("can_use_tool", offer["suggestions"].clone(),
            claude_session_rule_replay_qualified(tool, &offer["suggestions"])),
        "codex-app" => ("item/commandExecution/requestApproval", input.clone(), false),
        _ => return None,
    };
    let identity = canonical_grant_value(&json!({"v":1,"harness":context.harness,
        "family":family,"scope":"session","run_id":context.run_id,"native_id":native_id,
        "process_generation":context.process_generation,"tool":tool,"descriptor":descriptor}));
    let digest = Sha256::digest(serde_json::to_vec(&identity).ok()?);
    Some(NativeSessionGrant { v:1, harness:context.harness.into(), family:family.into(),
        scope:"session".into(), digest:digest.iter().map(|byte| format!("{byte:02x}")).collect(),
        host_replay_qualified })
}

/// The harness's answer line. `always` is the request's Always allow offer, when the owner chose it.
pub fn permission_reply(harness: &str, request_id: &str, allow: bool, input: &Value, message: &str) -> Option<String> {
    permission_reply_always(harness, request_id, allow, input, message, None)
}

pub fn permission_reply_always(harness: &str, request_id: &str, allow: bool, input: &Value, message: &str, always: Option<&Value>) -> Option<String> {
    let always = always.filter(|_| allow);
    match harness {
        "codex-app" => {
            let id: Value = serde_json::from_str(request_id).unwrap_or(Value::String(request_id.to_string()));
            let decision = if always.is_some() { "acceptForSession" } else if allow { "accept" } else { "decline" };
            Some(format!("{}\n", json!({"id": id, "result": {"decision": decision}})))
        }
        "opencode-serve" => Some(crate::opencode_bridge::permission_line(request_id, allow, message)),
        crate::pi::HARNESS => Some(crate::pi::permission_line(request_id, allow)),
        "gemini" | "antigravity" => Some(crate::gemini_bridge::permission_line(request_id, allow, always.is_some())),
        "claude" => {
            let response = match always {
                Some(offer) => json!({"behavior": "allow", "updatedInput": input, "updatedPermissions": offer["suggestions"]}),
                None if allow => json!({"behavior": "allow", "updatedInput": input}),
                None => json!({"behavior": "deny", "message": message}),
            };
            Some(format!("{}\n", json!({"type": "control_response", "response": {"subtype": "success", "request_id": request_id, "response": response}})))
        }
        _ => None,
    }
}

/// The kind of a Codex app-server failure, from its typed `codexErrorInfo` only (no word matching). The values and their HTTP-status variants are Codex's own
/// (app-server-protocol/src/protocol/v2/shared.rs `CodexErrorInfo`; protocol/src/error.rs
/// `to_codex_protocol_error` maps every usage limit, depleted credit and spend cap to
/// `usageLimitExceeded`, a refresh that failed for good to `unauthorized`, and a request that got
/// no HTTP answer to a variant whose `httpStatusCode` is null). Anything else is "other".
/// Codex 0.174.0 gives an API key's, project's or organization's spend limit its own value
/// (`apiKeySpendLimitExceeded`, `projectSpendLimitExceeded`, `organizationSpendLimitExceeded`;
/// 0.165 sent those as `usageLimitExceeded`), and capacity on a policy-restricted route
/// `policyCapacityUnavailable`, which Codex retries as it does `serverOverloaded`
/// (rust-v0.174.0: v2/shared.rs lines 76-94, protocol/src/error.rs lines 538-540 and 591-607).
pub fn codex_error_class(info: &Value) -> &'static str {
    if let Some(kind) = info.as_str() {
        return match kind {
            "usageLimitExceeded" | "apiKeySpendLimitExceeded" | "projectSpendLimitExceeded"
            | "organizationSpendLimitExceeded" => "quota",
            "rateLimitExceeded" => "rate_limit",
            "unauthorized" => "auth",
            "serverOverloaded" | "policyCapacityUnavailable" | "internalServerError" => "service_unavailable",
            "contextWindowExceeded" => "context_window",
            "modelNotFound" => "model_unavailable",
            _ => "other",
        };
    }
    let Some((variant, inner)) = info.as_object().and_then(|o| o.iter().next()) else { return "other" };
    if !matches!(variant.as_str(), "httpConnectionFailed" | "responseStreamConnectionFailed"
        | "responseStreamDisconnected" | "responseTooManyFailedAttempts") {
        return "other";
    }
    match inner.get("httpStatusCode") {
        Some(Value::Null) => "network",
        Some(code) => match code.as_u64() {
            Some(401 | 403) => "auth",
            Some(429) => "rate_limit",
            Some(500..=599) => "service_unavailable",
            _ => "other",
        },
        None => "other",
    }
}

/// The HTTP status a Codex error names, when it names one.
pub fn codex_error_status(info: &Value) -> Option<u64> {
    info.as_object()?.values().next()?.get("httpStatusCode")?.as_u64()
}

fn codex_app_error(message: &str, source: &Value) -> Norm {
    let class = codex_error_class(&source["codexErrorInfo"]);
    Norm::Error { class: class.into(), message: truncate(message, 2000), semantic_authority: class != "other" }
}

/// The kind of a Claude Code failure, from the typed fields its stream-json frames carry only
/// (Claude Code 2.1.311 and 2.1.332: the assistant error frame's `error`, `api_error`, `api_error_status`; the
/// result's `terminal_reason`, `api_error`, `api_error_status`). `usage_limit_reached` is the
/// account's own limit; `rate_limit` without it is the server's throttle (the schema says so).
pub fn claude_error_class(v: &Value) -> &'static str {
    match v["api_error"].as_str() {
        Some("usage_limit_reached") => return "quota",
        Some("model_requires_usage_credits" | "long_context_credits_required") => return "credits_required",
        _ => {}
    }
    if matches!(v["terminal_reason"].as_str(), Some("prompt_too_long" | "blocking_limit")) {
        return "context_window";
    }
    let status = v["api_error_status"].as_u64();
    match v["error"].as_str() {
        Some("authentication_failed" | "oauth_org_not_allowed") => return "auth",
        Some("rate_limit") => return "rate_limit",
        Some("billing_error") => return "quota",
        Some("model_not_found") => return "model_unavailable",
        Some("server_error" | "unknown") if status.is_none() => return "network",
        _ => {}
    }
    match status {
        Some(401 | 403) => "auth",
        Some(429) => "rate_limit",
        Some(500..=599) => "service_unavailable",
        _ => "other",
    }
}

/// OpenCode in Overseer runs local models only.
pub const OPENCODE_LOCAL_ONLY: &str = "OpenCode in Overseer runs local models only; it needs no sign-in";

/// OpenCode's own provider ids for cloud services (models.dev, as OpenCode 1.15 names them). An
/// OpenCode model `<provider>/<model>` on one of these is refused before launch.
const OPENCODE_CLOUD_PROVIDERS: &[&str] = &["openai", "anthropic", "opencode", "google", "google-vertex",
    "google-vertex-anthropic", "github-copilot", "github-models", "openrouter", "amazon-bedrock", "azure",
    "xai", "groq", "mistral", "deepseek", "togetherai", "fireworks-ai", "cerebras", "vercel", "perplexity"];

/// The cloud provider an OpenCode model names, if it names one.
pub fn opencode_cloud_provider(model: &str) -> Option<&str> {
    let provider = model.split_once('/')?.0;
    OPENCODE_CLOUD_PROVIDERS.contains(&provider).then_some(provider)
}

/// The value of an `opencode run` option among a launch's extra arguments (`-m x`, `--model x`
/// or `--model=x`).
fn opencode_arg<'a>(args: &'a [String], names: &[&str]) -> Option<&'a str> {
    args.iter().enumerate().find_map(|(i, a)| {
        if names.contains(&a.as_str()) {
            return args.get(i + 1).map(String::as_str);
        }
        names.iter().find_map(|n| a.strip_prefix(n).and_then(|rest| rest.strip_prefix('=')))
    }).filter(|v| !v.is_empty())
}

/// How long reading OpenCode's resolved configuration at a launch may take (its first start in a
/// new profile also creates its database).
const OPENCODE_CONFIG_READ: std::time::Duration = std::time::Duration::from_secs(60);

/// The model an `opencode run` turn without one uses, from OpenCode's own resolved configuration:
/// `opencode debug config` (OpenCode 1.15.13 prints `Config.get()` as JSON), run with the launch's
/// environment and folder. See `opencode_default_model`. Refused when it cannot be read.
fn opencode_configured_model(program: &Path, env: &BTreeMap<String, String>, cwd: &Path, agent: Option<&str>) -> Result<String> {
    let read = crate::auto_collect::opencode_cli_output(program, env, cwd, &["debug", "config", "--pure"],
        std::time::Instant::now() + OPENCODE_CONFIG_READ)
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).map_err(|_| anyhow::anyhow!("its output is not JSON")));
    let config = match read {
        Ok(config) => config,
        Err(e) => bail!("{OPENCODE_LOCAL_ONLY}: this task has no model, and Overseer could not read the default model of its OpenCode configuration ({e}). Choose a local model for the task"),
    };
    opencode_default_model(&config, agent).ok_or_else(|| anyhow::anyhow!(
        "{OPENCODE_LOCAL_ONLY}: this task has no model, and its OpenCode configuration names no default model, so OpenCode would pick one by itself. Choose a local model for the task"))
}

/// The model OpenCode 1.15.13 gives a new turn without one, as its resolved configuration names it
/// (`session/prompt.ts`: the agent's model, else `Provider.defaultModel()`, which is the
/// configuration's `model` when it has one): `agent.<name>.model` for the turn's agent (`--agent`,
/// else `default_agent`, else `build`), else `model`. None when the configuration names neither:
/// OpenCode would then choose from its recent models or its first provider, which this cannot
/// see, so the launch is refused.
pub(crate) fn opencode_default_model(config: &Value, agent: Option<&str>) -> Option<String> {
    let agent = agent.or_else(|| config["default_agent"].as_str()).unwrap_or("build");
    [&config["agent"][agent]["model"], &config["model"]].into_iter()
        .find_map(|m| m.as_str().filter(|m| !m.is_empty()).map(str::to_string))
}

fn structured_error(message: &str, source: &Value) -> Norm {
    structured_error_class(crate::bridge_words::classify(message), message, source, false)
}

fn structured_error_class(class: &str, message: &str, source: &Value, semantic_authority: bool) -> Norm {
    let retry_after_ms = source.get("retryAfterMs").or_else(|| source.get("retry_after_ms"))
        .and_then(Value::as_i64)
        .filter(|ms| (1..=86_400_000).contains(ms));
    match (class, retry_after_ms) {
        ("rate_limit" | "service_unavailable", Some(retry_after_ms)) => Norm::ErrorRetryAfter {
            class: class.into(), message: truncate(message, 2000), retry_after_ms, semantic_authority,
        },
        _ => Norm::Error { class: class.into(), message: truncate(message, 2000), semantic_authority },
    }
}

pub(crate) fn truncate(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut end = max;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}… [truncated {} bytes]", &s[..end], s.len() - end)
}

pub fn parse(harness: &str, stream: &str, line: &str) -> Vec<Norm> {
    if stream == "i" || stream == "x" {
        return vec![Norm::Ignored];
    }
    if harness == "generic" {
        return vec![Norm::Text { role: if stream == "e" { "stderr".into() } else { "stdout".into() }, text: truncate(line, 8192) }];
    }
    if harness == "opencode" {
        if let Some(declined) = opencode_auto_rejected(line) {
            return vec![declined];
        }
    }
    // A harness's stderr is words, never a failure kind.
    if stream == "e" {
        return vec![Norm::Text { role: "stderr".into(), text: truncate(line, 8192) }];
    }
    let Ok(v) = serde_json::from_str::<Value>(line) else {
        return vec![Norm::Unparsed(truncate(line, 8192))];
    };
    match harness {
        "codex-app" => parse_codex_app(&v),
        "claude" => parse_claude(&v),
        "opencode" => parse_opencode(&v),
        "opencode-serve" => crate::opencode_bridge::parse(&v),
        crate::pi::HARNESS => crate::pi::parse(&v),
        "gemini" => crate::gemini_bridge::parse(&v),
        "antigravity" => crate::gemini_bridge::parse(&v),
        _ => vec![Norm::Unparsed(truncate(line, 8192))],
    }
}

/// `opencode run` cannot ask: it rejects every permission its rules leave at "ask" and prints
/// `! permission requested: bash (git push *); auto-rejecting` (OpenCode 1.15). Said plainly, with
/// what to do (AC-337).
pub fn opencode_auto_rejected(line: &str) -> Option<Norm> {
    let plain: String = line.chars().filter(|c| !c.is_control()).collect();
    let at = plain.find("permission requested: ")?;
    let rest = plain[at + "permission requested: ".len()..].trim_end();
    let rest = rest.strip_suffix("auto-rejecting")?.trim_end().trim_end_matches(';');
    // Drop leftover colour codes ("[0m") that lost their escape character above.
    let rest = rest.split("[0m").collect::<String>();
    let (permission, patterns) = match rest.split_once(" (") {
        Some((p, pats)) => (p.trim().to_string(), pats.trim_end_matches(')').to_string()),
        None => (rest.trim().to_string(), String::new()),
    };
    let on = if patterns.is_empty() { String::new() } else { format!(" for {}", truncate(&patterns, 120)) };
    Some(Norm::Declined { text: format!(
        "OpenCode asked for permission to use {}{on}, and refused it by itself: `opencode run` cannot ask you. The agent goes on without it. To let it through, allow it in OpenCode's permission settings, or do that step yourself.",
        truncate(&permission, 60)) })
}

fn s(v: &Value) -> String {
    v.as_str().map(str::to_string).unwrap_or_default()
}

fn codex_child_status(state: &str) -> Option<String> {
    Some(
        match state {
            "pending_init" => "queued",
            "running" | "in_progress" => "running",
            "completed" | "shutdown" => "completed",
            "errored" | "failed" => "failed",
            "interrupted" => "interrupted",
            "not_found" => "unknown",
            "" => return None,
            other => other,
        }
        .to_string(),
    )
}

/// Tool input (as JSON, capped at 8 KiB) and output (capped at 8 KiB) for the conversation view.
fn tool_detail(id: String, input: Option<Value>, output: Option<&str>, status: &str, is_error: bool) -> Norm {
    let input = input.filter(|v| !v.is_null()).map(|v| {
        let text = v.to_string();
        if text.len() > 8192 { json!({"truncated": truncate(&text, 8192)}) } else { v }
    });
    Norm::ToolDetail { id, input, output: output.map(|o| truncate(o, 8192)), status: if status.is_empty() { None } else { Some(status.to_string()) }, is_error, exit_code: None }
}

fn parse_codex_collab(item: &Value, done: bool) -> Vec<Norm> {
    let tool = s(&item["tool"]);
    let mut out = vec![Norm::Tool { name: format!("collab:{tool}"), id: item["id"].as_str().map(str::to_string), summary: truncate(&s(&item["prompt"]), 500) }];
    let receivers: Vec<String> = item["receiver_thread_ids"].as_array().map(|a| a.iter().map(s).collect()).unwrap_or_default();
    let states = item["agents_states"].as_object().cloned().unwrap_or_default();
    for id in receivers.iter().chain(states.keys().filter(|k| !receivers.contains(k))) {
        let state = &states.get(id).cloned().unwrap_or(Value::Null);
        let status = codex_child_status(state["status"].as_str().unwrap_or_default());
        let text = state["message"].as_str().map(|m| truncate(m, 8192));
        out.push(Norm::Child {
            native_id: id.clone(),
            parent_native: None,
            title: if tool == "spawn_agent" { Some(truncate(&s(&item["prompt"]), 200)) } else { None },
            status: if done { status } else { None },
            text,
            only_if_known: tool != "spawn_agent",
            evidence: format!("codex collab_tool_call {tool} {}", s(&item["id"])),
        });
    }
    out
}

/// Codex app-server (JSON-RPC 2.0 over stdio). Responses to Overseer's own requests are
/// surfaced as `RpcResult`; server requests for approval become `Permission`; any other
/// server request is answered with a JSON-RPC error so the server never waits silently.
pub fn parse_codex_app(v: &Value) -> Vec<Norm> {
    let method = v["method"].as_str();
    let has_id = v.get("id").map(|i| !i.is_null()).unwrap_or(false);
    if has_id && method.is_none() {
        return vec![Norm::RpcResult { id: v["id"].as_str().map(str::to_string).unwrap_or_else(|| v["id"].to_string()), result: v["result"].clone(), error: v.get("error").cloned().filter(|e| !e.is_null()) }];
    }
    let params = &v["params"];
    if has_id {
        let id = v["id"].to_string();
        return match method.unwrap_or_default() {
            m @ ("item/commandExecution/requestApproval" | "execCommandApproval") => vec![Norm::Permission {
                request_id: id,
                tool: format!("command: {}", params["command"].as_str().map(str::to_string).unwrap_or_else(|| params["command"].to_string())),
                input: params.clone(),
                // The app server's v2 decision "acceptForSession" (docs/verification/AC-01.md).
                always: (m == "item/commandExecution/requestApproval").then(|| json!({"label": "this command for the rest of the session"})),
            }],
            "item/fileChange/requestApproval" | "applyPatchApproval" => vec![Norm::Permission { request_id: id, tool: "file change".into(), input: params.clone(), always: None }],
            "item/permissions/requestApproval" => vec![Norm::Permission { request_id: id, tool: "permissions".into(), input: params.clone(), always: None }],
            other => vec![
                Norm::Text { role: "system".into(), text: format!("harness request {other} is not supported by Overseer; declined") },
                Norm::Send(format!("{}\n", json!({"id": v["id"], "error": {"code": -32601, "message": format!("{other} not supported by Overseer")}}))),
            ],
        };
    }
    match method.unwrap_or_default() {
        "" => vec![Norm::Unparsed(truncate(&v.to_string(), 4000))],
        "thread/started" => {
            let t = &params["thread"];
            if t["parentThreadId"].is_string() { vec![Norm::Ignored] } else { vec![Norm::Session(s(&t["id"]))] }
        }
        "turn/started" => vec![Norm::TurnId(s(&params["turn"]["id"])), Norm::Running],
        "turn/completed" => {
            let turn = &params["turn"];
            let status = s(&turn["status"]);
            let mut out = Vec::new();
            if let Some(msg) = turn["error"]["message"].as_str() {
                out.push(codex_app_error(msg, &turn["error"]));
            }
            out.push(Norm::TurnDone { ok: status == "completed", summary: Some(status) });
            out
        }
        "thread/tokenUsage/updated" => {
            let usage = &params["tokenUsage"];
            // The turn it reports on (typed `turnId`), kept with the usage. Codex resends its token
            // snapshot on every usage or rate-limit update (core session/mod.rs send_token_count_event,
            // 0.165), and `total` is the thread's running count, so a report with the same turn and
            // the same `total` adds no tokens: the daemon records it once.
            let mut recorded = usage.clone();
            if let (Some(turn), Some(fields)) = (params["turnId"].as_str(), recorded.as_object_mut()) {
                fields.insert("turnId".into(), json!(turn));
            }
            let mut out = vec![Norm::Usage(recorded)];
            // The last model call's tokens against the model's window (Codex's own context meter).
            if let (Some(used), Some(window)) = (usage["last"]["totalTokens"].as_u64(), usage["modelContextWindow"].as_u64().filter(|w| *w > 0)) {
                out.push(Norm::Context(json!({"used": used, "window": window})));
            }
            out
        }
        "account/rateLimits/updated" => vec![Norm::Usage(json!({"rate_limits": params["rateLimits"]}))],
        "turn/plan/updated" => crate::plan::from_codex_app(params).map(Norm::Plan).into_iter().collect(),
        // `willRetry: true` is Codex's own retry notice: the turn goes on (notification.rs
        // ErrorNotification). Only `willRetry: false` is the failure, repeated on turn/completed.
        "error" if params["willRetry"] == true => vec![Norm::Retry {
            status: codex_error_status(&params["error"]["codexErrorInfo"]),
            kind: codex_error_class(&params["error"]["codexErrorInfo"]).into(),
            attempt: None, of: None, delay_ms: None,
            message: truncate(&s(&params["error"]["message"]), 2000),
        }],
        "error" => vec![codex_app_error(&s(&params["error"]["message"]), &params["error"])],
        "item/started" | "item/completed" => {
            let item = &params["item"];
            let done = method == Some("item/completed");
            let id = item["id"].as_str().map(str::to_string);
            match item["type"].as_str().unwrap_or_default() {
                "agentMessage" if done => vec![Norm::Text { role: "assistant".into(), text: truncate(&s(&item["text"]), 16384) }],
                "reasoning" if done => {
                    let text = item["summary"].as_array().map(|a| a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join("\n")).unwrap_or_default();
                    if text.is_empty() { vec![Norm::Ignored] } else { vec![Norm::Text { role: "reasoning".into(), text: truncate(&text, 4096) }] }
                }
                "commandExecution" => {
                    let mut out = vec![Norm::Tool { name: "shell".into(), id: id.clone(), summary: truncate(&format!("{} [{}{}]", s(&item["command"]), s(&item["status"]), item["exitCode"].as_i64().map(|c| format!(", exit {c}")).unwrap_or_default()), 2000) }];
                    if let Some(id) = id {
                        // A command that ran has an exit code; a non-zero one is the command's answer, not a
                        // failure to run. Codex marks those "failed" too, so only a refusal ("declined") or a
                        // "failed" with no exit code (the command never ran) is reported as an error.
                        let exit_code = item["exitCode"].as_i64();
                        let refused = item["status"] == "declined" || (item["status"] == "failed" && exit_code.is_none());
                        if let Norm::ToolDetail { id, input, output, status, is_error, .. } = tool_detail(id, Some(json!({"command": item["command"], "cwd": item["cwd"]})), item["aggregatedOutput"].as_str(), &s(&item["status"]), refused) {
                            out.push(Norm::ToolDetail { id, input, output, status, is_error, exit_code });
                        }
                    }
                    // A use of a skill: Codex's own parsed read of its SKILL.md, or a SKILL.md named
                    // in a compound command Codex can't parse ("unknown") whose output holds that
                    // skill's own `name:` line.
                    if done {
                        let cwd = Path::new(item["cwd"].as_str().unwrap_or_default());
                        let output = s(&item["aggregatedOutput"]);
                        for action in item["commandActions"].as_array().into_iter().flatten() {
                            let paths: Vec<String> = match action["type"].as_str() {
                                Some("read") if item["status"] == "completed" => vec![s(&action["path"])],
                                Some("unknown") if item["exitCode"].is_i64() => s(&action["command"]).split(|c: char| c.is_whitespace() || ";|&'\"<>()".contains(c)).map(String::from).collect(),
                                _ => continue,
                            };
                            for path in paths.into_iter().map(|p| cwd.join(p)) {
                                let (Some(dir), Some(skill)) = (path.parent(), path.parent().and_then(Path::file_name)) else { continue };
                                let named = action["type"] == "read" || output.lines().any(|l| l.trim() == format!("name: {}", skill.to_string_lossy()));
                                if path.file_name().is_some_and(|n| n == "SKILL.md") && named {
                                    out.push(Norm::SkillServed { dir: dir.display().to_string(), text: None });
                                }
                            }
                        }
                    }
                    if done && item["status"] == "completed" {
                        if let (Some(turn),Some(tool),Some(command),Some(cwd),Some(code),Some(output)) =
                            (params["turnId"].as_str(),item["id"].as_str(),item["command"].as_str(),item["cwd"].as_str(),item["exitCode"].as_i64(),item["aggregatedOutput"].as_str()) {
                            if command.len()<=8192 && output.len()<=1024*1024 && !tool.is_empty() && !turn.is_empty() {
                                out.push(Norm::CommandResult {native_turn:turn.into(),tool:tool.into(),command:command.into(),cwd:cwd.into(),exit_code:code,output:output.into()});
                            }
                        }
                    }
                    out
                }
                "fileChange" => {
                    let paths: Vec<String> = item["changes"].as_array().map(|a| a.iter().map(|c| s(&c["path"])).collect()).unwrap_or_default();
                    if done && item["status"] == "completed" {
                        vec![Norm::FileChange { paths, kind: "patch".into(), confidence: "reported" }]
                    } else {
                        vec![Norm::Tool { name: "apply_patch".into(), id, summary: truncate(&format!("{} [{}]", paths.join(", "), s(&item["status"])), 2000) }]
                    }
                }
                "collabAgentToolCall" => {
                    let mut legacy = item.clone();
                    legacy["receiver_thread_ids"] = item["receiverThreadIds"].clone();
                    legacy["agents_states"] = item["agentsStates"].clone();
                    legacy["tool"] = json!(match item["tool"].as_str().unwrap_or_default() { "spawnAgent" => "spawn_agent", "wait" => "wait", "sendInput" => "send_input", "closeAgent" => "close_agent", o => o });
                    parse_codex_collab(&legacy, done)
                }
                "mcpToolCall" | "dynamicToolCall" | "webSearch" => vec![Norm::Tool { name: s(&item["type"]), id, summary: truncate(&item.to_string(), 1000) }],
                // Codex compacted the thread: the item carries only its id, no trigger and no
                // token counts (fixtures/harness-compaction/codex-app-server).
                "contextCompaction" if done => vec![Norm::Context(compaction(None, None, None))],
                // Plan mode's proposed plan: the completed item is authoritative (its deltas are not).
                "plan" if done => crate::plan::from_codex_plan_item(item).map(Norm::Plan).into_iter().collect(),
                _ => vec![Norm::Ignored],
            }
        }
        // A notification the pinned protocol has and Overseer does not show; one it does not
        // know is kept as raw output with the parser version (AC-20).
        m if CODEX_NOTIFICATIONS.contains(&m) => vec![Norm::Ignored],
        _ => vec![Norm::Unparsed(truncate(&v.to_string(), 4000))],
    }
}

/// Every server notification of the pinned Codex app server (rust-v0.177.4,
/// app-server-protocol/src/protocol/common.rs `server_notification_definitions!`).
const CODEX_NOTIFICATIONS: [&str; 89] = ["error","thread/started","thread/status/changed","thread/readState/changed","thread/archived","thread/deleted","thread/unarchived","thread/closed","thread/reverted","skills/changed","thread/name/updated","thread/section/changed","thread/attachment/updated","thread/goal/updated","thread/prediction/updated","thread/goal/cleared","thread/queue/changed","project/changed","thread/project/updated","thread/environment/connected","thread/environment/disconnected","thread/settings/updated","thread/tokenUsage/updated","turn/started","hook/started","turn/completed","hook/completed","turn/diff/updated","turn/plan/updated","item/started","item/autoApprovalReview/started","item/autoApprovalReview/completed","autoApprovalReview/strictReviewRequired","item/completed","rawResponseItem/completed","rawResponse/completed","item/agentMessage/delta","item/plan/delta","command/exec/outputDelta","process/outputDelta","thread/search/partial","process/exited","item/commandExecution/outputDelta","item/commandExecution/terminalInteraction","item/fileChange/outputDelta","item/fileChange/patchUpdated","serverRequest/resolved","item/mcpToolCall/progress","mcpServer/oauthLogin/completed","mcpServer/startupStatus/updated","mcpServer/event/stream/notification","account/updated","account/gatewayOAuth/changed","account/rateLimits/updated","app/list/updated","remoteControl/status/changed","externalAgentConfig/import/progress","externalAgentConfig/import/completed","fs/changed","item/reasoning/summaryTextDelta","item/reasoning/summaryPartAdded","item/reasoning/textDelta","thread/compacted","thread/sample/textDelta","model/rerouted","model/verification","modelProvider/authRecoveryStarted","modelProvider/authRecoveryCompleted","turn/moderationMetadata","model/safetyBuffering/updated","warning","guardianWarning","deprecationNotice","configWarning","fuzzyFileSearch/sessionUpdated","fuzzyFileSearch/sessionCompleted","thread/realtime/started","thread/realtime/itemAdded","thread/realtime/item/started","thread/realtime/item/transcript/delta","thread/realtime/item/completed","thread/realtime/transcript/delta","thread/realtime/transcript/done","thread/realtime/outputAudio/delta","thread/realtime/sdp","thread/realtime/error","thread/realtime/closed","windows/worldWritableWarning","windowsSandbox/setupCompleted"];

/// Re-scope app-server norms that belong to a child thread (`params.threadId` differs from
/// the root thread): their text/tools become that child's output, their turn completion
/// becomes the child's status, and their spawns nest under the child.
pub fn scope_codex_app_child(thread: &str, norms: Vec<Norm>) -> Vec<Norm> {
    let evidence = format!("codex app-server notification for child thread {thread}");
    norms
        .into_iter()
        .map(|n| match n {
            Norm::Text { role, text } => Norm::Child { native_id: thread.into(), parent_native: None, title: None, status: None, text: Some(if role == "assistant" { text } else { format!("[{role}] {text}") }), only_if_known: true, evidence: evidence.clone() },
            Norm::Tool { name, summary, .. } => Norm::Child { native_id: thread.into(), parent_native: None, title: None, status: None, text: Some(format!("[tool {name}] {summary}")), only_if_known: true, evidence: evidence.clone() },
            Norm::TurnDone { ok, .. } => Norm::Child { native_id: thread.into(), parent_native: None, title: None, status: Some(if ok { "completed" } else { "failed" }.into()), text: None, only_if_known: true, evidence: evidence.clone() },
            Norm::Child { native_id, parent_native: None, title, status, text, only_if_known, evidence } => Norm::Child { native_id, parent_native: Some(thread.into()), title, status, text, only_if_known, evidence },
            // A sub-agent's context (its window, its compaction) is not the agent's own.
            Norm::TurnId(_) | Norm::Entry(_) | Norm::Running | Norm::Session(_) | Norm::Usage(_) | Norm::Quota(_) | Norm::Context(_) | Norm::ToolDetail { .. } | Norm::CommandResult { .. } | Norm::BackgroundLaunched(_) | Norm::BackgroundNotified(_) | Norm::MainContinues | Norm::Plan(_) | Norm::Mode(_) | Norm::Effort(_) => Norm::Ignored,
            other => other,
        })
        .collect()
}

#[cfg(test)]
mod command_exit_results {
    use super::*;

    /// Items shaped like Codex 0.162.1's generated app-server schema (`ThreadItem::commandExecution`,
    /// `CommandExecutionStatus` = inProgress | completed | failed | declined, `exitCode` int32 or null).
    fn detail(status: &str, exit_code: Value) -> (bool, Option<i64>) {
        let row = json!({"method":"item/completed","params":{"turnId":"t","item":{"type":"commandExecution","id":"c1","command":"cargo test","cwd":"/w","commandActions":[],"status":status,"exitCode":exit_code,"aggregatedOutput":"error: test failed"}}});
        parse_codex_app(&row).into_iter().find_map(|n| match n { Norm::ToolDetail { is_error, exit_code, .. } => Some((is_error, exit_code)), _ => None }).unwrap()
    }

    /// Each tool's own report of a skill use: the folder and, where the tool echoes it, the text.
    #[test]
    fn each_tool_reports_a_skill_use_with_its_folder() {
        let served = |norms: Vec<Norm>| norms.into_iter().find_map(|n| match n { Norm::SkillServed { dir, text } => Some((dir, text)), _ => None });
        // Claude Code 2.1.311: its synthetic message after the Skill tool (stream-json).
        let claude = json!({"type":"user","isSynthetic":true,"parent_tool_use_id":null,"message":{"role":"user",
            "content":[{"type":"text","text":"Base directory for this skill: /served/skills/example-skill\n\nBODY\n"}]}});
        assert_eq!(served(parse_claude(&claude)), Some(("/served/skills/example-skill".into(), Some("BODY\n".into()))));
        let plain = json!({"type":"user","message":{"role":"user","content":[{"type":"text","text":"Base directory for this skill: /x\n\nY"}]}});
        assert_eq!(served(parse_claude(&plain)), None, "only Claude Code's own synthetic message counts");
        // Codex: the recorded item (fixtures/codex-skill-read), its own parsed read of the SKILL.md.
        let mut item: Value = serde_json::from_str(include_str!("../../fixtures/codex-skill-read/command-item.json")).unwrap();
        item["type"] = json!("commandExecution"); item["id"] = json!("c1"); item["aggregatedOutput"] = json!("BODY");
        let codex = json!({"method":"item/completed","params":{"turnId":"t","item":item}});
        assert_eq!(served(parse_codex_app(&codex)), Some(("/probe/skills/example-skill".into(), None)));
        // Codex 0.174.0, live: one compound command ("unknown", exit 1) that printed the served SKILL.md.
        let item: Value = serde_json::from_str(include_str!("../../fixtures/codex-skill-read/compound-read-item.json")).unwrap();
        let dirs: Vec<String> = parse_codex_app(&json!({"method":"item/completed","params":{"turnId":"t","item":item.clone()}})).into_iter()
            .filter_map(|n| match n { Norm::SkillServed { dir, .. } => Some(dir), _ => None }).collect();
        assert!(dirs.iter().any(|d| d.starts_with("/probe/overseer/runs/") && d.ends_with("/skills/live-check")), "{dirs:?}");
        let mut silent = item; silent["aggregatedOutput"] = json!("/probe/overseer/worktrees\n");
        assert_eq!(served(parse_codex_app(&json!({"method":"item/completed","params":{"turnId":"t","item":silent}}))), None, "named but not printed");
        // OpenCode 1.15.13: the skill tool's output and metadata.dir.
        let output = "<skill_content name=\"example-skill\">\n# Skill: example-skill\n\nBODY\n\nBase directory for this skill: file:///served/example-skill\nRelative paths in this skill are relative to this base directory.";
        let opencode = json!({"type":"tool_use","part":{"tool":"skill","callID":"k1","state":{"status":"completed","input":{"name":"example-skill"},
            "output":output,"metadata":{"name":"example-skill","dir":"/served/example-skill"}}}});
        assert_eq!(served(parse_opencode(&opencode)), Some(("/served/example-skill".into(), Some("BODY".into()))));
    }

    #[test]
    fn a_command_that_ran_reports_its_exit_code_not_an_error() {
        assert_eq!(detail("failed", json!(101)), (false, Some(101)));
        assert_eq!(detail("completed", json!(1)), (false, Some(1)));
        assert_eq!(detail("completed", json!(0)), (false, Some(0)));
    }

    #[test]
    fn only_what_codex_reports_as_not_run_is_an_error() {
        assert_eq!(detail("declined", Value::Null), (true, None));
        assert_eq!(detail("failed", Value::Null), (true, None));
    }
}

#[cfg(test)]
mod goal_command_results {
    use super::*;

    #[test]
    fn only_complete_main_native_command_fields_produce_a_bound_result() {
        let valid = json!({"method":"item/completed","params":{"turnId":"native-turn","item":{"type":"commandExecution","id":"tool","command":"node check.js","cwd":"/owned","status":"completed","exitCode":1,"aggregatedOutput":"not yet"}}});
        assert!(parse_codex_app(&valid).iter().any(|norm| matches!(norm, Norm::CommandResult { exit_code: 1, .. })));

        let mut cases = Vec::new();
        for field in ["id", "command", "cwd", "exitCode", "aggregatedOutput"] {
            let mut row = valid.clone();
            row["params"]["item"].as_object_mut().unwrap().remove(field);
            cases.push(row);
        }
        let mut row = valid.clone();
        row["params"].as_object_mut().unwrap().remove("turnId");
        cases.push(row);
        let mut row = valid.clone();
        row["params"]["item"]["status"] = json!("declined");
        cases.push(row);
        let mut row = valid.clone();
        row["params"]["item"]["exitCode"] = json!("0");
        cases.push(row);
        let mut row = valid.clone();
        row["method"] = json!("item/started");
        cases.push(row);

        for row in cases {
            assert!(
                !parse_codex_app(&row).iter().any(|norm| matches!(norm, Norm::CommandResult { .. })),
                "incomplete or noncompleted native frame: {row}"
            );
        }
    }
}

/// A command or skill name as Claude Code reports it (`review`, `my-plugin:deploy`, `mcp__x__y`).
fn command_name(v: &Value) -> Option<String> {
    let name = v.as_str()?.trim().trim_start_matches('/');
    (!name.is_empty() && name.len() <= 128 && name.chars().all(|c| c.is_alphanumeric() || "-_:.".contains(c))).then(|| name.to_string())
}

fn command_names(v: &Value) -> Vec<String> {
    let mut seen = HashSet::new();
    v.as_array().map(|a| a.iter().take(1024).filter_map(command_name).filter(|n| seen.insert(n.clone())).collect()).unwrap_or_default()
}

/// The commands Claude Code's `system/init` says this session offers in print mode (G3): every
/// user-invocable command and skill, and the ones whose UX needs its own terminal.
fn claude_commands(v: &Value) -> Option<Value> {
    if !v["slash_commands"].is_array() {
        return None;
    }
    let named = |key: &str| -> Vec<String> {
        v[key].as_array().map(|a| a.iter().take(256).filter_map(|x| command_name(if x.is_object() { &x["name"] } else { x })).collect()).unwrap_or_default()
    };
    Some(json!({
        "harness": "claude",
        "slash_commands": command_names(&v["slash_commands"]),
        "skills": command_names(&v["skills"]),
        "terminal": command_names(&v["terminal_slash_commands"]),
        "agents": named("agents"),
        "plugins": named("plugins"),
        "mcp_servers": named("mcp_servers"),
    }))
}

/// Tokens a Claude model call put in the context window: its input, the cache it read and wrote,
/// and its output (which the next call carries). None when the call reported no usage.
pub fn claude_context_tokens(usage: &Value) -> Option<u64> {
    let keys = ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens"];
    if !keys.iter().any(|k| usage[*k].is_u64()) {
        return None;
    }
    Some(keys.iter().map(|k| usage[*k].as_u64().unwrap_or(0)).sum())
}

/// Each model's context window and output reserve, from Claude's `result.modelUsage`.
fn claude_context_windows(model_usage: &Value) -> Option<Value> {
    let map: serde_json::Map<String, Value> = model_usage.as_object()?.iter().take(16).filter_map(|(model, u)| {
        let window = u["contextWindow"].as_u64().filter(|w| *w > 0)?;
        Some((model.clone(), json!({"window": window, "max_output": u["maxOutputTokens"].as_u64()})))
    }).collect();
    (!map.is_empty()).then(|| Value::Object(map))
}

/// Claude Code's own compaction points (read from Claude Code 2.1.311's defaults): the effective
/// window keeps room for the reply (up to 20,000 tokens), auto-compact starts 13,000 tokens before
/// that, and its own warning 20,000 before auto-compact. A setting such as
/// CLAUDE_AUTOCOMPACT_PCT_OVERRIDE moves the real point, so these are labelled "about".
pub fn claude_compact_points(window: u64, max_output: Option<u64>) -> Option<(u64, u64)> {
    let effective = window.checked_sub(max_output.unwrap_or(20_000).min(20_000))?;
    let compact = effective.checked_sub(13_000).filter(|c| *c > 0)?;
    Some((compact, compact.saturating_sub(20_000)))
}

/// The `context` event's payload: tokens used of the window, and where the harness compacts.
pub fn context_payload(harness: &str, model: Option<&str>, used: u64, window: u64, max_output: Option<u64>) -> Value {
    let mut p = json!({"harness": harness, "used": used, "window": window, "fraction": (used as f64 / window.max(1) as f64).min(1.0)});
    if let Some(m) = model.filter(|m| !m.is_empty()) {
        p["model"] = json!(m);
    }
    if harness == "claude" {
        if let Some((compact, warn)) = claude_compact_points(window, max_output) {
            p["compact_at"] = json!(compact);
            p["warn_at"] = json!(warn);
        }
    } else if matches!(harness, crate::opencode_bridge::HARNESS | crate::pi::HARNESS) {
        let reserved = crate::opencode_bridge::response_reserve(window);
        p["compact_at"] = json!(window - 2 * reserved);
    }
    p
}

/// A harness compacted the conversation: the `Norm::Context` reading, with only the fields it
/// reported. The trigger is kept only as one of the two the harnesses type (`auto`, `manual`).
pub fn compaction(trigger: Option<&str>, pre_tokens: Option<u64>, post_tokens: Option<u64>) -> Value {
    let mut c = json!({"compacted": true});
    if let Some(t) = trigger.filter(|t| matches!(*t, "auto" | "manual")) {
        c["trigger"] = json!(t);
    }
    if let Some(n) = pre_tokens {
        c["pre_tokens"] = json!(n);
    }
    if let Some(n) = post_tokens {
        c["post_tokens"] = json!(n);
    }
    c
}

pub fn parse_claude(v: &Value) -> Vec<Norm> {
    let ty = v["type"].as_str().unwrap_or_default();
    let parent = v["parent_tool_use_id"].as_str().map(str::to_string);
    match ty {
        "system" => match v["subtype"].as_str() {
            Some("init") => {
                let mut out = vec![Norm::Session(s(&v["session_id"])), Norm::Running, Norm::Text { role: "system".into(), text: format!("session started (model {})", s(&v["model"])) }];
                if let Some(commands) = claude_commands(v) {
                    out.push(Norm::Commands(commands));
                }
                // An MCP server that needs a sign-in cannot ask for it in print mode: its tools are
                // simply missing. Said, with what to do (AC-337).
                for server in v["mcp_servers"].as_array().into_iter().flatten().filter(|s| s["status"] == "needs-auth") {
                    let name = truncate(server["name"].as_str().unwrap_or("an MCP server"), 60);
                    out.push(Norm::Declined { text: format!(
                        "Claude Code's MCP server {name} needs you to sign in, and Claude Code cannot ask for it here: its tools are missing from this run. Sign in once with `/mcp` in Claude Code on this account, then send the agent a message." ) });
                }
                out
            }
            // Claude Code compacted the conversation (by /compact or on its own), with its own
            // trigger and token counts (fixtures/harness-compaction/claude).
            Some("compact_boundary") => {
                let m = &v["compact_metadata"];
                vec![Norm::Context(compaction(m["trigger"].as_str(), m["pre_tokens"].as_u64(), m["post_tokens"].as_u64()))]
            }
            // Claude Code's own retry notice: the request goes on (attempt of max_retries, after
            // retry_delay_ms; error_status null when no HTTP answer came).
            Some("api_retry") => vec![Norm::Retry {
                status: v["error_status"].as_u64(),
                kind: v["error"].as_str().unwrap_or("unknown").chars().take(40).collect(),
                attempt: v["attempt"].as_u64(), of: v["max_retries"].as_u64(), delay_ms: v["retry_delay_ms"].as_u64(),
                message: String::new(),
            }],
            Some("background_tasks_changed") => vec![Norm::BackgroundTasks(v["tasks"].as_array().map(|a| a.len()).unwrap_or(0))],
            Some(sub) if sub.starts_with("task_") && v["tool_use_id"].is_string() => {
                let status = match v["status"].as_str() {
                    Some("completed") => Some("completed".to_string()),
                    Some("failed") | Some("error") => Some("failed".to_string()),
                    Some("killed") | Some("stopped") => Some("interrupted".to_string()),
                    Some("running") => Some("running".to_string()),
                    _ if sub == "task_started" => Some("running".to_string()),
                    _ => None,
                };
                // Claude 2.x does not stream a subagent's final reply; `task_notification` carries it as `summary`.
                let text = if sub == "task_notification" { v["summary"].as_str().filter(|t| !t.is_empty()).map(|t| truncate(t, 8192)) } else { None };
                let mut out = vec![Norm::Child { native_id: s(&v["tool_use_id"]), parent_native: None, title: v["description"].as_str().map(str::to_string), status, text, only_if_known: true, evidence: format!("claude system {sub}") }];
                // Only a background task the main agent launched (spawn depth 1) brings another
                // top-level turn; a subagent's own background child is reported back to that
                // subagent, so waiting for a turn on its account would hold the run open forever.
                let top_level = v["spawn_depth"].as_u64().map_or(true, |d| d <= 1);
                if sub == "task_started" && v["is_backgrounded"] == true && top_level {
                    out.push(Norm::BackgroundLaunched(s(&v["task_id"])));
                } else if sub == "task_notification" {
                    out.push(Norm::BackgroundNotified(s(&v["task_id"])));
                }
                out
            }
            _ => vec![Norm::Ignored],
        },
        "assistant" | "user" => {
            let mut out = Vec::new();
            // A main-chain message's own id (never a sub-agent's, which lives in its side chain).
            if parent.is_none() && v["error"].is_null() && v["isReplay"] != true {
                if let Some(uuid) = v["uuid"].as_str().filter(|u| !u.is_empty() && u.len() <= 80) {
                    out.push(Norm::Entry(uuid.to_string()));
                }
            }
            if let Some(err) = v["error"].as_str() {
                let text = v["message"]["content"][0]["text"].as_str().unwrap_or(err).to_string();
                let class = claude_error_class(v);
                // The account's own limit carries its numbers (api_error_params.rate_limit_info):
                // the same meter a rate_limit_event gives. Claude Code 2.1.332 also puts a
                // rate_limit_info on model_requires_usage_credits, which its schema calls that one
                // refusal's record, not the account's meter.
                if let Some(info) = v["api_error_params"].get("rate_limit_info")
                    .filter(|i| i.is_object() && v["api_error"] == "usage_limit_reached") {
                    out.push(Norm::Quota(json!({"type": "rate_limit_event", "rate_limit_info": info})));
                }
                out.push(Norm::Error { class: class.into(), message: truncate(&text, 2000), semantic_authority: class != "other" });
                return out;
            }
            let content = &v["message"]["content"];
            let items: Vec<Value> = match content {
                Value::String(t) => vec![json!({"type": "text", "text": t})],
                Value::Array(a) => a.clone(),
                _ => vec![],
            };
            for c in items {
                match c["type"].as_str().unwrap_or_default() {
                    "text" => {
                        let text = truncate(&s(&c["text"]), 16384);
                        match &parent {
                            Some(p) => out.push(Norm::Child { native_id: p.clone(), parent_native: None, title: None, status: None, text: Some(if ty == "user" { format!("Prompt: {text}") } else { text }), only_if_known: true, evidence: "claude parent_tool_use_id".into() }),
                            None if ty == "assistant" => out.push(Norm::Text { role: "assistant".into(), text }),
                            // Claude Code's own message after the Skill tool: the folder and the text served.
                            None if v["isSynthetic"] == true => {
                                let full = s(&c["text"]);
                                if let Some((dir, body)) = full.strip_prefix("Base directory for this skill: ").and_then(|r| r.split_once("\n\n")) {
                                    out.push(Norm::SkillServed { dir: dir.to_string(), text: Some(body.to_string()) });
                                }
                            }
                            None => {}
                        }
                    }
                    "tool_use" => {
                        let name = s(&c["name"]);
                        let id = s(&c["id"]);
                        let input = &c["input"];
                        if name == "Task" || name == "Agent" {
                            let title = input["description"].as_str().or(input["subagent_type"].as_str()).unwrap_or("subagent").to_string();
                            out.push(Norm::Child { native_id: id.clone(), parent_native: parent.clone(), title: Some(title), status: Some("running".into()), text: None, only_if_known: false, evidence: format!("claude tool_use {name} {id}{}", parent.as_ref().map(|p| format!(" inside {p}")).unwrap_or_default()) });
                        }
                        if let Some(path) = input["file_path"].as_str().or(input["notebook_path"].as_str()) {
                            if ["Write", "Edit", "MultiEdit", "NotebookEdit"].contains(&name.as_str()) {
                                out.push(Norm::FileChange { paths: vec![path.to_string()], kind: name.to_lowercase(), confidence: "tool-input" });
                            }
                        }
                        let summary = truncate(&input.to_string(), 1000);
                        match &parent {
                            Some(p) => out.push(Norm::Child { native_id: p.clone(), parent_native: None, title: None, status: None, text: Some(format!("[tool {name}] {summary}")), only_if_known: true, evidence: "claude parent_tool_use_id".into() }),
                            None => {
                                // The agent's own plan (plan view): its todo list, or the plan it asks to approve.
                                out.extend(match name.as_str() {
                                    "TodoWrite" => crate::plan::from_claude_todos(input),
                                    "ExitPlanMode" => crate::plan::from_claude_plan(input),
                                    _ => None,
                                }.map(Norm::Plan));
                                out.push(Norm::Tool { name, id: Some(id.clone()), summary });
                                out.push(tool_detail(id, Some(input.clone()), None, "started", false));
                            }
                        }
                    }
                    "tool_result" => {
                        let id = s(&c["tool_use_id"]);
                        let failed = c["is_error"].as_bool().unwrap_or(false);
                        if parent.is_none() {
                            let text = match &c["content"] {
                                Value::String(t) => t.clone(),
                                Value::Array(a) => a.iter().filter_map(|x| x["text"].as_str()).collect::<Vec<_>>().join("\n"),
                                other => other.to_string(),
                            };
                            out.push(tool_detail(id.clone(), None, Some(&text), if failed { "failed" } else { "completed" }, failed));
                            out.push(Norm::MainContinues);
                        }
                        out.push(Norm::Child { native_id: id, parent_native: parent.clone(), title: None, status: Some(if failed { "failed" } else { "completed" }.into()), text: None, only_if_known: true, evidence: "claude tool_result".into() });
                    }
                    _ => {}
                }
            }
            // The main agent's latest model call: its input (with the cache) and output are what
            // the next call carries, which is how full the context window is.
            if ty == "assistant" && parent.is_none() {
                if let Some(used) = claude_context_tokens(&v["message"]["usage"]) {
                    out.push(Norm::Context(json!({"used": used, "model": v["message"]["model"].as_str()})));
                }
            }
            if out.is_empty() { vec![Norm::Ignored] } else { out }
        }
        "result" => {
            let is_error = v["is_error"].as_bool().unwrap_or(false);
            let result = s(&v["result"]);
            let mut out = vec![Norm::Usage(json!({"usage": v["usage"], "total_cost_usd": v["total_cost_usd"], "num_turns": v["num_turns"]}))];
            if is_error {
                // The result repeats the turn's typed failure (terminal_reason, api_error,
                // api_error_status); its text is never read for a kind.
                let class = claude_error_class(v);
                out.push(Norm::Error { class: class.into(), message: truncate(&result, 2000), semantic_authority: class != "other" });
            }
            if let Some(denials) = v["permission_denials"].as_array().filter(|d| !d.is_empty()) {
                let tools: Vec<String> = denials.iter().map(|d| s(&d["tool_name"])).collect();
                out.push(Norm::Error { class: "permission_denied".into(), message: format!("{} tool request(s) were denied during this turn: {}", denials.len(), tools.join(", ")), semantic_authority: true });
            }
            if let Some(windows) = claude_context_windows(&v["modelUsage"]) {
                out.push(Norm::Context(json!({"windows": windows})));
            }
            let ids: Vec<String> = v["user_message_uuids"].as_array().into_iter().flatten().filter_map(|x| x.as_str().map(str::to_string)).collect();
            let queued = v["queued_turn_count"].as_u64().unwrap_or(0);
            if !ids.is_empty() || queued > 0 {
                out.push(Norm::SteerConsumed { ids, queued });
            }
            out.push(Norm::TurnDone { ok: !is_error, summary: Some(truncate(&result, 300)) });
            out
        }
        "command_lifecycle" => match (v["command_uuid"].as_str(), v["state"].as_str()) {
            (Some(id), Some(state)) => vec![Norm::SteerState { id: id.into(), state: state.into() }],
            _ => vec![Norm::Ignored],
        },
        "control_request" => {
            let req = &v["request"];
            if req["subtype"] == "can_use_tool" {
                vec![Norm::Permission { request_id: s(&v["request_id"]), tool: s(&req["tool_name"]), input: req["input"].clone(), always: if req["suppress_always_allow_rule"] == true { None } else { claude_always(&req["permission_suggestions"]) } }]
            } else {
                vec![Norm::Unparsed(truncate(&v.to_string(), 2000))]
            }
        }
        // Usage limits as Claude reports them (AC-62): the account's windows and reset times.
        "rate_limit_event" => {
            let mut out = vec![Norm::Quota(v.clone())];
            if let Some(info) = v.get("rate_limit_info") {
                if info["status"] == "rejected" {
                    out.push(Norm::Error {
                        class: "quota".into(),
                        message: "Claude reported that this account reached its usage limit".into(),
                        semantic_authority: true,
                    });
                }
                // Account usage needs the known meter fields, not arbitrary
                // provider prose that may accompany the native event.
                let mut meter = serde_json::Map::new();
                for key in ["status", "rateLimitType"] {
                    if let Some(value) = info[key].as_str() {
                        meter.insert(key.into(), json!(value));
                    }
                }
                if let Some(value) = info["resetsAt"].as_i64() {
                    meter.insert("resetsAt".into(), json!(value));
                }
                let mut windows = serde_json::Map::new();
                // The schema's windows (rate_limit_info.unifiedWindows in Claude Code 2.1.311).
                for key in ["five_hour", "seven_day", "seven_day_overage_included"] {
                    let window = &info["unifiedWindows"][key];
                    let mut fields = serde_json::Map::new();
                    if let Some(value) = window["utilization"].as_f64() {
                        fields.insert("utilization".into(), json!(value));
                    }
                    if let Some(value) = window["resetsAt"].as_i64() {
                        fields.insert("resetsAt".into(), json!(value));
                    }
                    if !fields.is_empty() {
                        windows.insert(key.into(), Value::Object(fields));
                    }
                }
                meter.insert("unifiedWindows".into(), Value::Object(windows));
                out.push(Norm::Usage(json!({"rate_limits": {"claude_rate_limit": meter}})));
            }
            out
        },
        // Partial messages (`--include-partial-messages`): only the main agent's text deltas
        // matter, for a reply that streams in; thinking and tool-input deltas are not shown.
        "stream_event" => {
            let event = &v["event"];
            if parent.is_some() {
                return vec![Norm::Ignored];
            }
            match event["type"].as_str() {
                Some("message_start") => vec![Norm::TextBlockStart],
                Some("content_block_start") if event["content_block"]["type"] == "text" => vec![Norm::TextBlockStart],
                Some("content_block_delta") if event["delta"]["type"] == "text_delta" => {
                    match event["delta"]["text"].as_str().filter(|t| !t.is_empty()) {
                        Some(text) => vec![Norm::TextDelta(text.to_string())],
                        None => vec![Norm::Ignored],
                    }
                }
                _ => vec![Norm::Ignored],
            }
        }
        "control_response" => vec![Norm::Ignored],
        _ => vec![Norm::Unparsed(truncate(&v.to_string(), 4000))],
    }
}

/// An OpenCode error's Overseer class, from its typed fields only, never its words. OpenCode 1.15.13
/// reports an error as `NamedError.toObject()`, `{name, data}` (`packages/core/src/util/error.ts`),
/// with the names of `src/session/message-error.ts` and `src/session/message-v2.ts`; an `APIError`
/// carries the provider's `statusCode` when it answered, and `isRetryable`
/// (`MessageV2.fromError`, `ProviderError.parseAPICallError`), and the provider's own answer in
/// `responseBody`, whose `error.code` OpenCode reads for a quota (`ProviderError.parseStreamError`).
pub(crate) fn opencode_error_class(error: &Value) -> &'static str {
    let data = &error["data"];
    match error["name"].as_str() {
        Some("MessageAbortedError") => "aborted",
        Some("ProviderAuthError") => "auth",
        Some("APIError") if matches!(opencode_provider_code(data).as_deref(), Some("insufficient_quota" | "usage_not_included")) => "quota",
        Some("APIError") => match data["statusCode"].as_u64() {
            Some(401 | 403) => "auth",
            Some(429) => "rate_limit",
            Some(503) => "service_unavailable",
            Some(500..=599) => "network",
            Some(_) => "other",
            // No answer from the provider: a reset or refused connection, a header timeout or a
            // broken stream, each of which OpenCode marks retryable.
            None if data["isRetryable"] == true => "network",
            None => "other",
        },
        _ => "other",
    }
}

/// The provider's own error code in an OpenCode `APIError`'s `responseBody` (`{"error": {"code"}}`).
fn opencode_provider_code(data: &Value) -> Option<String> {
    let body: Value = serde_json::from_str(data["responseBody"].as_str()?).ok()?;
    body["error"]["code"].as_str().map(str::to_string)
}

/// How long an OpenCode `APIError` asks to wait, from the provider's `retry-after-ms` or
/// `retry-after` (seconds) response header, read as OpenCode's own `SessionRetry.delay` reads them.
fn opencode_retry_after_ms(error: &Value) -> Option<i64> {
    let headers = &error["data"]["responseHeaders"];
    let number = |key: &str| headers[key].as_str().and_then(|v| v.trim().parse::<f64>().ok()).filter(|n| n.is_finite() && *n > 0.0);
    number("retry-after-ms").or_else(|| number("retry-after").map(|s| s * 1000.0))
        .map(|ms| ms.ceil() as i64).filter(|ms| (1..=86_400_000).contains(ms))
}

/// An OpenCode error event's `error` as a typed Overseer error (see `opencode_error_class`).
pub(crate) fn opencode_error(message: &str, error: &Value) -> Norm {
    let class = opencode_error_class(error);
    match (class, opencode_retry_after_ms(error)) {
        ("rate_limit" | "service_unavailable", Some(retry_after_ms)) => Norm::ErrorRetryAfter {
            class: class.into(), message: truncate(message, 2000), retry_after_ms, semantic_authority: true },
        _ => Norm::Error { class: class.into(), message: truncate(message, 2000), semantic_authority: true },
    }
}

/// The skill text in OpenCode's skill tool output (1.15.13 and 1.19.6): after its heading, before
/// "Base directory for this skill".
pub fn opencode_skill_body(output: &str) -> Option<&str> {
    output.split_once("\n\n").map(|(_, rest)| rest).and_then(|rest| rest.rsplit_once("\n\nBase directory for this skill: ")).map(|(body, _)| body)
}

pub fn parse_opencode(v: &Value) -> Vec<Norm> {
    let ty = v["type"].as_str().unwrap_or_default();
    let part = &v["part"];
    let mut out = Vec::new();
    if let Some(sid) = v["sessionID"].as_str().or(part["sessionID"].as_str()) {
        out.push(Norm::Session(sid.to_string()));
    }
    match ty {
        "step_start" => out.push(Norm::Running),
        "text" => out.push(Norm::Text { role: "assistant".into(), text: truncate(&s(&part["text"]), 16384) }),
        "reasoning" => out.push(Norm::Text { role: "reasoning".into(), text: truncate(&s(&part["text"]), 4096) }),
        "tool_use" | "tool" => {
            let tool = s(&part["tool"]);
            let state = &part["state"];
            let input = &state["input"];
            let status = s(&state["status"]);
            let output = if status == "error" {
                state["error"].as_str().or(state["output"].as_str())
            } else {
                state["output"].as_str()
            };
            if tool == "task" {
                // OpenCode's task tool runs a child session; its id appears in metadata when available.
                let child = state["metadata"]["sessionId"].as_str().or(state["metadata"]["sessionID"].as_str()).map(str::to_string);
                let native = child.clone().unwrap_or_else(|| s(&part["callID"]));
                out.push(Norm::Child {
                    native_id: native,
                    parent_native: None,
                    title: input["description"].as_str().map(str::to_string),
                    status: Some(match status.as_str() { "completed" => "completed", "error" => "failed", _ => "running" }.into()),
                    text: None, // child transcript comes only from role-qualified store observations
                    only_if_known: false,
                    evidence: format!("opencode task tool call {} ({})", s(&part["callID"]), if child.is_some() { "child session id reported" } else { "child session id not reported; call id used" }),
                });
            }
            // OpenCode's skill tool: the folder it loaded and the text it served.
            if tool == "skill" && status == "completed" {
                if let (Some(dir), Some(text)) = (state["metadata"]["dir"].as_str(), output) {
                    out.push(Norm::SkillServed { dir: dir.to_string(), text: opencode_skill_body(text).map(str::to_string) });
                }
            }
            if ["edit", "write", "patch", "multiedit"].contains(&tool.as_str()) && status == "completed" {
                if let Some(p) = input["filePath"].as_str().or(input["file_path"].as_str()) {
                    out.push(Norm::FileChange { paths: vec![p.to_string()], kind: tool.clone(), confidence: "tool-input" });
                }
            }
            // The agent's own plan (plan view): the list OpenCode saved, once its tool completed.
            if tool == "todowrite" && status == "completed" {
                out.extend(crate::plan::from_opencode(input).map(Norm::Plan));
            }
            out.push(Norm::Tool { name: tool, id: part["callID"].as_str().map(str::to_string), summary: truncate(&format!("{} [{}]", input, status), 1000) });
            if let Some(id) = part["callID"].as_str() {
                out.push(tool_detail(id.to_string(), Some(input.clone()), output, &status, status == "error"));
            }
        }
        "step_finish" => {
            out.push(Norm::Usage(json!({"tokens": part["tokens"], "cost": part["cost"], "reason": part["reason"]})));
            if part["reason"] == "stop" {
                out.push(Norm::TurnDone { ok: true, summary: None });
            }
        }
        "error" => {
            let msg = v["error"]["data"]["message"].as_str().or(v["error"]["message"].as_str()).map(str::to_string).unwrap_or_else(|| v["error"].to_string());
            out.push(opencode_error(&msg, &v["error"]));
            out.push(Norm::TurnDone { ok: false, summary: Some(truncate(&msg, 300)) });
        }
        _ => out.push(Norm::Unparsed(truncate(&v.to_string(), 4000))),
    }
    out
}

/// Read-only evidence from a proven descendant session. This type deliberately cannot
/// carry permissions, sends, session ownership, usage, completion or RPC authority.
#[derive(Debug, Clone, PartialEq)]
pub enum OpenCodeObservation {
    Text { role: String, text: String, truncated: bool },
    Tool { name: String, id: String, input: Value, status: String, output: Option<String>, input_truncated: bool, output_truncated: bool },
}
#[derive(Debug, Clone)]
pub struct OpenCodePart {
    pub native_id: String,
    pub part_id: String,
    pub observation: OpenCodeObservation,
}
pub struct OpenCodeStorePage {
    pub children: Vec<Norm>,
    pub parts: Vec<OpenCodePart>,
    pub next_row: i64,
    pub end_row: i64,
}

/// A bounded rotating scan, rather than a timestamp watermark: SQLite updates can
/// share a millisecond (including updates to an earlier part). Each pass revisits
/// all parts; durable normalized-state dedupe in the daemon suppresses replays.
/// A separate bounded recent/new-row lane prevents cached history from imposing
/// one poll interval per history page on live activity. A deliberately backdated
/// update outside that lane is discovered by the reconciliation sweep instead.
/// Parent links, project and directory must all agree with the captured root.
/// Unknown schemas/busy stores return an error without changing daemon state.
pub fn opencode_store_page(db: &Path, root_session: &str, after_row: i64, through_row: i64) -> Result<OpenCodeStorePage> {
    use rusqlite::{Connection, OpenFlags};
    let conn = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    // OpenCode's own file, opened read-only: its journal mode is OpenCode's to choose. A busy
    // read is never shown; the tail loop retries the same page on its next poll (1.2 s), so a
    // longer wait here would only hold up this run's live output.
    conn.busy_timeout(std::time::Duration::from_millis(100))?;
    let tx = conn.unchecked_transaction()?;
    let mut stmt = conn.prepare(
        "WITH RECURSIVE tree(id, parent_id, title, depth) AS (
           SELECT s.id,s.parent_id,s.title,1 FROM session s JOIN session r ON r.id=?1
             WHERE s.id<>r.id AND s.parent_id=r.id AND s.project_id=r.project_id AND s.directory=r.directory
           UNION ALL SELECT s.id,s.parent_id,s.title,t.depth+1 FROM session s JOIN tree t ON s.parent_id=t.id
             JOIN session r ON r.id=?1 WHERE s.id<>r.id AND t.depth<16 AND s.project_id=r.project_id AND s.directory=r.directory LIMIT 257)
         SELECT tree.id,tree.parent_id,substr(tree.title,1,1000),
           (SELECT json_extract(p.data,'$.state.status') FROM part p WHERE p.session_id=tree.parent_id
             AND json_extract(p.data,'$.tool')='task'
             AND coalesce(json_extract(p.data,'$.state.metadata.sessionId'),json_extract(p.data,'$.state.metadata.sessionID'))=tree.id
             ORDER BY p.time_updated DESC,p.id DESC LIMIT 1)
         FROM tree ORDER BY tree.depth,tree.id LIMIT 257")?;
    let rows = stmt.query_map([root_session], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,Option<String>>(3)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if rows.len()>256 { bail!("OpenCode descendant scope exceeds observation bound"); }
    let mut children=Vec::new();
    let mut parts=Vec::new();
    let mut ids=Vec::new();
    for (id,parent,title,status) in rows {
        if id.len()>512 || parent.len()>512 {bail!("OpenCode session identity exceeds observation bound");}
        if ids.contains(&id) {bail!("OpenCode session lineage is cyclic");}
        ids.push(id.clone());
        children.push(Norm::Child { native_id:id.clone(),parent_native:if parent==root_session {None}else{Some(parent)},title:Some(title),
            status:match status.as_deref(){Some("completed")=>Some("completed".into()),Some("error")=>Some("failed".into()),Some("running"|"pending")=>Some("running".into()),_=>None},
            text:None,only_if_known:false,evidence:format!("opencode session store: session {id} parent_id link") });
    }
    // At most 384 projected parts per poll across three bounded lanes.
    // Join the actual message owner; a forged
    // part.session_id cannot borrow another session's message/role.
    let mut next_row=after_row;
    let mut scanned=0;
    let mut end_row=through_row;
    if !ids.is_empty() {
        let scope=serde_json::to_string(&ids)?;
        if end_row==0 {end_row=conn.query_row("SELECT coalesce(max(rowid),0) FROM part WHERE session_id IN (SELECT value FROM json_each(?1))",[&scope],|r|r.get(0))?;}
        // Reconcile 128 historical rows, and independently inspect the 128 most
        // recently updated plus 128 newest inserted rows. The latter also catches
        // new rows whose timestamps equal (or precede) a cached high-water mark.
        let history={
            let mut query=conn.prepare("SELECT rowid FROM part WHERE session_id IN (SELECT value FROM json_each(?1)) AND rowid>?2 AND rowid<=?3 ORDER BY rowid LIMIT 128")?;
            let rows=query.query_map(rusqlite::params![scope,after_row,end_row],|r|r.get::<_,i64>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        scanned=history.len();next_row=history.last().copied().unwrap_or(after_row);
        let mut selected:std::collections::BTreeSet<i64>=history.into_iter().collect();
        for order in ["time_updated DESC,rowid DESC","rowid DESC"] {
            let mut query=conn.prepare(&format!("SELECT rowid FROM part WHERE session_id IN (SELECT value FROM json_each(?1)) ORDER BY {order} LIMIT 128"))?;
            for row in query.query_map([&scope],|r|r.get::<_,i64>(0))? {selected.insert(row?);}
        }
        let selected=serde_json::to_string(&selected)?;
        // Project fields inside SQLite instead of clipping a whole JSON document:
        // an oversized output must never hide the tool name, identity or state.
        let mut query=conn.prepare("SELECT p.rowid,p.session_id,p.id,json_extract(p.data,'$.type'),
          substr(json_extract(p.data,'$.text'),1,16384),length(cast(json_extract(p.data,'$.text') AS BLOB)),
          substr(json_extract(p.data,'$.tool'),1,201),substr(json_extract(p.data,'$.callID'),1,201),json_extract(p.data,'$.state.status'),
          substr(json_extract(p.data,'$.state.input'),1,8192),length(cast(json_extract(p.data,'$.state.input') AS BLOB)),
          substr(CASE WHEN json_extract(p.data,'$.state.status')='error' THEN coalesce(json_extract(p.data,'$.state.error'),json_extract(p.data,'$.state.output')) ELSE json_extract(p.data,'$.state.output') END,1,8192),
          length(cast(CASE WHEN json_extract(p.data,'$.state.status')='error' THEN coalesce(json_extract(p.data,'$.state.error'),json_extract(p.data,'$.state.output')) ELSE json_extract(p.data,'$.state.output') END AS BLOB)),
          json_extract(m.data,'$.role'),substr(json_extract(p.data,'$.state.input.filePath'),1,4097),substr(json_extract(p.data,'$.state.input.file_path'),1,4097),CASE WHEN json_type(p.data,'$.state.input.offset')='integer' THEN json_extract(p.data,'$.state.input.offset') END
          FROM part p JOIN message m ON m.id=p.message_id AND m.session_id=p.session_id
          WHERE p.session_id IN (SELECT value FROM json_each(?1)) AND p.rowid IN (SELECT value FROM json_each(?2))
          ORDER BY p.rowid LIMIT 384")?;
        let rows=query.query_map(rusqlite::params![scope,selected], |r|Ok((
          r.get::<_,i64>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,Option<String>>(3)?,
          r.get::<_,Option<String>>(4)?,r.get::<_,Option<i64>>(5)?,r.get::<_,Option<String>>(6)?,r.get::<_,Option<String>>(7)?,r.get::<_,Option<String>>(8)?,
          r.get::<_,Option<String>>(9)?,r.get::<_,Option<i64>>(10)?,r.get::<_,Option<String>>(11)?,r.get::<_,Option<i64>>(12)?,r.get::<_,Option<String>>(13)?,r.get::<_,Option<String>>(14)?,r.get::<_,Option<String>>(15)?,r.get::<_,Option<i64>>(16)?)))?;
        for row in rows {
            let (row,native_id,part_id,kind,text,text_bytes,name,id,status,input,input_bytes,output,output_bytes,role,file_path,legacy_path,offset)=row?;
            let _=row;
            if part_id.len()>512 {continue;}
            let observation=match (kind.as_deref(),role.as_deref()) {
                (Some("text"),Some(role @ ("assistant"|"user")))=>text.map(|text|OpenCodeObservation::Text{role:role.into(),truncated:text_bytes.unwrap_or(0)>16384,text:truncate(&text,16384)}),
                (Some("reasoning"),Some("assistant"))=>text.map(|text|OpenCodeObservation::Text{role:"reasoning".into(),truncated:text_bytes.unwrap_or(0)>4096,text:truncate(&text,4096)}),
                (Some("tool"),Some("assistant"))=>{
                    match (name,id,status) {
                        (Some(name),Some(id),Some(status)) if name.len()<=200 && id.len()<=200 && ["pending","running","completed","error"].contains(&status.as_str()) => {
                            let input_truncated=input_bytes.unwrap_or(0)>8192;
                            let input=input.unwrap_or_else(||"{}".into());
                            let mut input=if input_truncated {json!({"truncated":true,"original_bytes":input_bytes,"excerpt":truncate(&input,8192)})}else{serde_json::from_str::<Value>(&input).unwrap_or(Value::Null)};
                            if input_truncated {
                                if let Some(path)=file_path.filter(|p|p.len()<=4096) {input["filePath"]=json!(path);}
                                if let Some(path)=legacy_path.filter(|p|p.len()<=4096) {input["file_path"]=json!(path);}
                                if let Some(offset)=offset {input["offset"]=json!(offset);}
                            }
                            Some(OpenCodeObservation::Tool{name,id,input,status,output:output.map(|t|truncate(&t,8192)),input_truncated,output_truncated:output_bytes.unwrap_or(0)>8192})
                        },_=>None,
                    }
                },_=>None,
            };
            if let Some(observation)=observation {parts.push(OpenCodePart{native_id,part_id,observation});}
        }
    }
    if scanned<128 || next_row>=end_row {next_row=0;end_row=0;}
    drop(stmt);tx.commit()?;
    Ok(OpenCodeStorePage{children,parts,next_row,end_row})
}

pub fn opencode_store_children(db: &Path, root_session: &str) -> Result<Vec<Norm>> {
    Ok(opencode_store_page(db,root_session,0,0)?.children)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn native_store_fixture() -> (tempfile::TempDir, rusqlite::Connection) {
        let dir=tempfile::tempdir().unwrap();
        let db=rusqlite::Connection::open(dir.path().join("native.db")).unwrap();
        db.execute_batch("CREATE TABLE session(id TEXT PRIMARY KEY,parent_id TEXT,title TEXT,project_id TEXT,directory TEXT);
          CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT,data TEXT);
          CREATE TABLE part(id TEXT PRIMARY KEY,message_id TEXT,session_id TEXT,time_updated INTEGER,data TEXT);
          INSERT INTO session VALUES('root',NULL,'Root','p','/work'),('child','root','Child','p','/work'),('grand','child','Grand','p','/work'),('foreign','root','Foreign','else','/work'),('other',NULL,'Other','p','/work');
          INSERT INTO message VALUES('prompt','grand','{\"role\":\"user\"}'),('answer','grand','{\"role\":\"assistant\"}'),('foreign-msg','other','{\"role\":\"assistant\"}');").unwrap();
        (dir,db)
    }
    fn native_part(db:&rusqlite::Connection,id:&str,message:&str,session:&str,data:Value) {
        db.execute("INSERT INTO part VALUES(?1,?2,?3,123,?4)",rusqlite::params![id,message,session,data.to_string()]).unwrap();
    }
    #[test]
    fn opencode_store_observations_bind_roles_lineage_and_typed_tools() {
        let (dir,db)=native_store_fixture();
        native_part(&db,"u","prompt","grand",json!({"type":"text","text":"user instruction"}));
        native_part(&db,"a","answer","grand",json!({"type":"text","text":"actual answer"}));
        native_part(&db,"read","answer","grand",json!({"type":"tool","tool":"read","callID":"call_14","state":{"status":"completed","input":{"filePath":"/work/a.txt","offset":88},"output":"line 88"}}));
        native_part(&db,"forged","foreign-msg","grand",json!({"type":"text","text":"foreign message"}));
        native_part(&db,"foreign","answer","foreign",json!({"type":"text","text":"foreign session"}));
        native_part(&db,"authority","answer","grand",json!({"type":"permission","requestID":"never grant"}));
        let page=opencode_store_page(&dir.path().join("native.db"),"root",0,0).unwrap();
        assert_eq!(page.children.len(),2);assert_eq!(page.parts.len(),3);
        assert!(page.children.iter().all(|n|matches!(n,Norm::Child{text:None,..})));
        assert!(page.parts.iter().any(|p|matches!(&p.observation,OpenCodeObservation::Text{role,text,..} if role=="user" && text=="user instruction")));
        assert!(page.parts.iter().any(|p|matches!(&p.observation,OpenCodeObservation::Text{role,text,..} if role=="assistant" && text=="actual answer")));
        assert!(page.parts.iter().any(|p|matches!(&p.observation,OpenCodeObservation::Tool{name,id,status,..} if name=="read" && id=="call_14" && status=="completed")));
        assert!(page.parts.iter().all(|p|p.native_id=="grand"));
    }
    #[test]
    fn opencode_store_large_unicode_tools_retain_identity_state_and_safe_paths() {
        let (dir,db)=native_store_fixture();
        native_part(&db,"large","answer","grand",json!({"type":"tool","tool":"write","callID":"actual-call","state":{"status":"completed","input":{"filePath":"/work/a.txt","offset":88,"content":"界".repeat(40000)},"output":"文".repeat(40000)}}));
        let page=opencode_store_page(&dir.path().join("native.db"),"root",0,0).unwrap();assert_eq!(page.parts.len(),1,"oversized JSON must not hide the action");
        let OpenCodeObservation::Tool{name,id,input,status,output,input_truncated,output_truncated}=&page.parts[0].observation else {panic!("expected actual tool")};
        assert_eq!((name.as_str(),id.as_str(),status.as_str()),("write","actual-call","completed"));assert!(*input_truncated&&*output_truncated);assert_eq!(input["filePath"],"/work/a.txt");assert_eq!(input["offset"],88);assert!(input["excerpt"].as_str().unwrap().len()<8300);assert!(output.as_ref().unwrap().len()<8300);
    }
    #[test]
    fn opencode_store_live_rows_do_not_wait_behind_cached_history() {
        let (dir,db)=native_store_fixture();let path=dir.path().join("native.db");
        let tx=db.unchecked_transaction().unwrap();
        for i in 0..2048 {native_part(&db,&format!("old-{i}"),"answer","grand",json!({"type":"text","text":format!("history {i}")}));}
        tx.commit().unwrap();
        // Current activity is found in one poll even when the rotating history
        // cursor is at the start. No 16 x 1.2-second backfill delay is permitted.
        native_part(&db,"fresh-read","answer","grand",json!({"type":"tool","tool":"read","callID":"new-call","state":{"status":"running","input":{},"output":""}}));
        db.execute("UPDATE part SET time_updated=124 WHERE id='fresh-read'",[]).unwrap();
        let first=opencode_store_page(&path,"root",0,0).unwrap();assert!(first.parts.len()<=384);
        assert!(first.parts.iter().any(|p|p.part_id=="fresh-read"));
        // An update to an OLD row also bypasses the reconciliation cursor.
        db.execute("UPDATE part SET time_updated=125,data=?1 WHERE id='old-1500'",[json!({"type":"tool","tool":"read","callID":"late-call","state":{"status":"completed","input":{"filePath":"/work/a.txt","offset":88},"output":"actual"}}).to_string()]).unwrap();
        let next=opencode_store_page(&path,"root",first.next_row,first.end_row).unwrap();
        assert!(next.parts.iter().any(|p|p.part_id=="old-1500" && matches!(&p.observation,OpenCodeObservation::Tool{status,input,..} if status=="completed"&&input["offset"]==88)));
        // New row shares the current updated timestamp: timestamp-only > cursors
        // would miss it, while the independent insertion lane still sees it.
        native_part(&db,"same-ms-new","answer","grand",json!({"type":"text","text":"same-ms actual"}));
        db.execute("UPDATE part SET time_updated=125 WHERE id='same-ms-new'",[]).unwrap();
        let same=opencode_store_page(&path,"root",next.next_row,next.end_row).unwrap();assert!(same.parts.iter().any(|p|p.part_id=="same-ms-new"));
    }
    #[test]
    fn opencode_store_busy_and_oversized_scope_fail_closed() {
        let (dir,db)=native_store_fixture();let path=dir.path().join("native.db");
        db.execute_batch("BEGIN EXCLUSIVE").unwrap();assert!(opencode_store_page(&path,"root",0,0).is_err());db.execute_batch("ROLLBACK").unwrap();
        assert_eq!(opencode_store_page(&path,"root",0,0).unwrap().children.len(),2);
        for i in 0..255 {db.execute("INSERT INTO session VALUES(?1,'root','child','p','/work')",[format!("extra-{i}")]).unwrap();}
        assert!(opencode_store_page(&path,"root",0,0).is_err());
    }
    #[test]
    fn opencode_store_bounded_pages_revisit_same_millisecond_updates() {
        let (dir,db)=native_store_fixture();let path=dir.path().join("native.db");
        for i in 0..140 {native_part(&db,&format!("p{i}"),"answer","grand",json!({"type":"text","text":format!("part {i}")}));}
        let first=opencode_store_page(&path,"root",0,0).unwrap();assert_eq!(first.parts.len(),140);assert!(first.next_row>0);
        let second=opencode_store_page(&path,"root",first.next_row,first.end_row).unwrap();assert!(second.parts.len()<=384);assert_eq!(second.next_row,0);
        // Neither IDs nor time_updated advance. A timestamp watermark loses this.
        db.execute("UPDATE part SET data=?1 WHERE id='p0'",[json!({"type":"text","text":"updated at same ms"}).to_string()]).unwrap();
        let revisit=opencode_store_page(&path,"root",0,0).unwrap();
        assert!(revisit.parts.iter().any(|p|matches!(&p.observation,OpenCodeObservation::Text{text,..} if text=="updated at same ms")));
        db.execute_batch("ALTER TABLE message RENAME TO unknown_message").unwrap();assert!(opencode_store_page(&path,"root",0,0).is_err());
    }

    #[test]
    fn opencode_native_tool_errors_keep_their_reason_without_inventing_turn_completion() {
        for tool in ["bash","task"] {
            let norms=parse_opencode(&json!({"type":"tool_use","part":{"tool":tool,"callID":"native-error","state":{"status":"error","input":{},"error":"The user rejected permission to use this specific tool call."}}}));
            assert!(norms.iter().any(|row|matches!(row,Norm::ToolDetail{output:Some(text),is_error:true,..} if text.contains("rejected permission"))));
            if tool=="task" {assert!(norms.iter().any(|row|matches!(row,Norm::Child{text:None,..})),"task result stays on the root tool, never a guessed child transcript");}
            assert!(!norms.iter().any(|row|matches!(row,Norm::TurnDone{..})),"tool errors do not prove terminal turn state");
        }
        let success=parse_opencode(&json!({"type":"tool_use","part":{"tool":"bash","callID":"native-ok","state":{"status":"completed","input":{},"output":"actual successful output","error":"stale error field"}}}));
        assert!(success.iter().any(|row|matches!(row,Norm::ToolDetail{output:Some(text),is_error:false,..} if text=="actual successful output")));
    }

    #[test]
    fn retry_after_is_never_read_from_codex_or_claude() {
        // Codex's app server types no Retry-After; a field that is not in its schema is not read,
        // and a throttle is the turn's typed kind alone.
        let native = json!({"method":"error","params":{"error":{"message":"rate limit exceeded: redacted",
            "codexErrorInfo":"rateLimitExceeded","additionalDetails":null,"misalignment":null,"retryAfterMs":300_000},
            "willRetry":false,"threadId":"t","turnId":"u"}});
        assert_eq!(parse_codex_app(&native), vec![Norm::Error { class: "rate_limit".into(),
            message: "rate limit exceeded: redacted".into(), semantic_authority: true }]);
    }

    /// The exact usage-limit replies of the pinned harnesses (fixtures/recorded-accounts/README.md
    /// cites the source of each line), with the reset words each prints filled in.
    fn limit_fixture(account: &str, file: &str) -> Vec<Value> {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/recorded-accounts").join(account).join(file);
        let text = std::fs::read_to_string(&path).unwrap();
        let reset = regex::Regex::new(r#""\{\{RESET:\+(\d+)\}\}""#).unwrap();
        let claude = regex::Regex::new(r"\{\{RESET_CLAUDE:\+\d+\}\}").unwrap();
        let codex = regex::Regex::new(r"\{\{RESET_CODEX:\+\d+\}\}").unwrap();
        text.lines().filter(|l| !l.trim().is_empty()).map(|l| {
            let l = reset.replace_all(l, |c: &regex::Captures| (1_800_000_000 + c[1].parse::<i64>().unwrap()).to_string());
            let l = claude.replace_all(&l, "5pm (America/Los_Angeles)");
            let l = codex.replace_all(&l, "Dec 2nd, 2026 7:58 AM");
            serde_json::from_str(&l.replace("{{SESSION}}", "s1").replace("{{CWD}}", "/w").replace("{{TURN}}", "t1")).unwrap()
        }).collect()
    }
    fn errors(norms: Vec<Norm>) -> Vec<(String, String, bool)> {
        norms.into_iter().filter_map(|n| match n {
            Norm::Error { class, message, semantic_authority } | Norm::ErrorRetryAfter { class, message, semantic_authority, .. } => Some((class, message, semantic_authority)),
            _ => None,
        }).collect()
    }

    fn opencode_errors() -> Value {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("fixtures/opencode-errors/1.15.13.json");
        serde_json::from_str::<Value>(&std::fs::read_to_string(path).unwrap()).unwrap()["errors"].clone()
    }

    /// OpenCode's errors are classed by their typed fields only (the error's name, the provider's
    /// status code, whether OpenCode marks it retryable), as OpenCode 1.15.13 builds them; words
    /// in a message that name a limit, a quota or the network change nothing.
    #[test]
    fn opencode_errors_are_classed_by_their_typed_fields_only() {
        let errors = opencode_errors();
        for (case, class) in [("connection_reset", "network"), ("header_timeout", "network"), ("stream_broken", "network"),
            ("too_many_requests", "rate_limit"), ("unavailable", "service_unavailable"), ("server_error", "network"),
            ("unauthorized", "auth"), ("model_not_found", "other"), ("bad_request_with_limit_words", "other"),
            ("stream_error_not_retryable", "other"), ("auth", "auth"), ("aborted", "aborted"), ("context_overflow", "other"),
            ("output_length", "other"), ("unknown_with_quota_words", "other"), ("quota_stream", "quota"), ("quota_http", "quota")] {
            assert_eq!(opencode_error_class(&errors[case]["error"]), class, "{case}");
        }
        assert_eq!(errors.as_object().unwrap().len(), 17, "every fixture is checked");
        // As `opencode run --format json` prints them (src/cli/cmd/run.ts, emit): the turn ends with
        // the typed class, and a provider's wait from its own retry headers.
        let event = |case: &str| json!({"type": "error", "timestamp": 1764400000000i64, "sessionID": "ses_fixture", "error": errors[case]["error"]});
        // The event's own session comes first, as for every OpenCode event that carries one.
        let norms = parse("opencode", "o", &event("too_many_requests").to_string());
        assert_eq!(norms[0], Norm::Session("ses_fixture".into()));
        assert_eq!(norms[1], Norm::ErrorRetryAfter { class: "rate_limit".into(), message: "Too Many Requests".into(), retry_after_ms: 7000, semantic_authority: true });
        assert_eq!(norms[2], Norm::TurnDone { ok: false, summary: Some("Too Many Requests".into()) });
        assert!(matches!(&parse("opencode", "o", &event("unavailable").to_string())[1], Norm::ErrorRetryAfter { retry_after_ms: 1500, .. }));
        assert_eq!(parse("opencode", "o", &event("unknown_with_quota_words").to_string())[1],
            Norm::Error { class: "other".into(), message: "You've hit your usage limit. Quota exceeded; network is down".into(), semantic_authority: true });
        // What OpenCode prints on its error stream is text, whatever it says.
        assert_eq!(parse("opencode", "e", "Error: 429 Too Many Requests: usage limit reached"),
            vec![Norm::Text { role: "stderr".into(), text: "Error: 429 Too Many Requests: usage limit reached".into() }]);
    }

    /// OpenCode runs local models only: a cloud provider's model is
    /// refused before launch; local and loopback providers pass.
    #[test]
    fn opencode_refuses_cloud_provider_models() {
        for model in ["openai/gpt-5", "anthropic/claude-sonnet-4", "opencode/grok-code", "github-copilot/gpt-4.1"] {
            assert!(opencode_cloud_provider(model).is_some(), "{model}");
        }
        for model in ["ollama/qwen3-coder:30b", "mlx/qwen", "mock/mock-coder", "fixture/model", "qwen3-coder"] {
            assert_eq!(opencode_cloud_provider(model), None, "{model}");
        }
    }

    /// What `opencode debug config` prints (OpenCode 1.15.13, `src/cli/cmd/debug/config.ts` writes
    /// `Config.get()` as JSON) for a profile whose `opencode.json` is `{"$schema", "model"}`, with
    /// Overseer's inline configuration: the keys in the order `src/config/config.ts` sets them.
    fn resolved_opencode_config(model: &str, extra: Value) -> Value {
        let mut config = json!({"$schema": "https://opencode.ai/config.json", "model": model, "agent": {}, "mode": {}, "plugin": [],
            "command": {}, "permission": {"question": "deny"}, "username": "user"});
        if model.is_empty() {
            config.as_object_mut().unwrap().remove("model");
        }
        for (k, v) in extra.as_object().unwrap() {
            config[k] = v.clone();
        }
        config
    }

    /// A task with no model runs on the model OpenCode's resolved configuration names for its
    /// agent (`agent.<name>.model`, else `model`); none named is none known.
    #[test]
    fn an_opencode_turn_without_a_model_uses_the_one_its_configuration_names() {
        let plain = resolved_opencode_config("ollama/qwen3-coder:30b", json!({}));
        assert_eq!(opencode_default_model(&plain, None).as_deref(), Some("ollama/qwen3-coder:30b"));
        let agents = resolved_opencode_config("ollama/qwen3-coder:30b", json!({"default_agent": "review",
            "agent": {"build": {"model": "openai/gpt-5"}, "review": {"model": "mlx/qwen", "mode": "primary"}}}));
        assert_eq!(opencode_default_model(&agents, None).as_deref(), Some("mlx/qwen"), "the default agent's own model");
        assert_eq!(opencode_default_model(&agents, Some("build")).as_deref(), Some("openai/gpt-5"), "the agent the launch names");
        assert_eq!(opencode_default_model(&agents, Some("plan")).as_deref(), Some("ollama/qwen3-coder:30b"), "an agent without one");
        let build = resolved_opencode_config("", json!({"agent": {"build": {"model": "anthropic/claude-sonnet-4"}}}));
        assert_eq!(opencode_default_model(&build, None).as_deref(), Some("anthropic/claude-sonnet-4"), "build is the default agent");
        assert_eq!(opencode_default_model(&resolved_opencode_config("", json!({})), None), None);
        assert_eq!(opencode_arg(&["--model=mlx/qwen".into()], &["-m", "--model"]), Some("mlx/qwen"));
        assert_eq!(opencode_arg(&["--title".into(), "t".into(), "-m".into(), "openai/gpt-5".into()], &["-m", "--model"]), Some("openai/gpt-5"));
        assert_eq!(opencode_arg(&["--title".into(), "t".into()], &["-m", "--model"]), None);
    }

    /// At launch, a task with no model is refused when OpenCode's resolved configuration (read with
    /// the launch's environment) defaults to a cloud provider, names no model, or cannot be read;
    /// a local default is passed on as the turn's model.
    #[test]
    fn an_opencode_task_without_a_model_is_refused_unless_its_default_is_local() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let program = dir.path().join("opencode");
        let answer = dir.path().join("config.json");
        let asked = dir.path().join("asked");
        std::fs::write(&program, format!("#!/bin/sh\nif [ \"$1 $2 $3\" = \"debug config --pure\" ]; then echo \"$PWD $OVERSEER_FIXTURE_PROFILE\" >> '{}'; exec /bin/cat '{}'; fi\nexit 9\n",
            asked.display(), answer.display())).unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
        let program_text = program.display().to_string();
        let cwd = dir.path().join("work");
        std::fs::create_dir(&cwd).unwrap();
        fn request<'a>(cwd: &'a Path, program: &'a str, extra: &'a [String]) -> LaunchReq<'a> {
            let profile_env = BTreeMap::from([("OVERSEER_FIXTURE_PROFILE".to_string(), "profile-a".to_string())]);
            LaunchReq { cwd, prompt: "work", mods: None, model: None, effort: None, sandbox: Some("workspace-write"), profile_env,
                resume_session: None, resume_at: None, fork_session: false, program_override: Some(program), args_override: None,
                extra_args: extra, permission_mode: None, images: &[], swarm_worker: false, swarm_tools: None, system_preface: None }
        }
        let error = |config: &Value| {
            std::fs::write(&answer, serde_json::to_string_pretty(config).unwrap()).unwrap();
            launch("opencode", &request(&cwd, &program_text, &[])).err().map(|e| e.to_string())
        };
        // A local default: passed on, so the turn runs on exactly that model.
        std::fs::write(&answer, serde_json::to_string_pretty(&resolved_opencode_config("ollama/qwen3-coder:30b", json!({}))).unwrap()).unwrap();
        let args = launch("opencode", &request(&cwd, &program_text, &[])).unwrap().args;
        assert!(args.windows(2).any(|w| w == ["-m", "ollama/qwen3-coder:30b"]), "{args:?}");
        assert_eq!(std::fs::read_to_string(&asked).unwrap().trim(), format!("{} profile-a", std::fs::canonicalize(&cwd).unwrap().display()),
            "read in the task's folder with the account's environment");
        // A cloud default, one for the default agent, none, or an unreadable configuration: refused.
        let cloud = error(&resolved_opencode_config("openai/gpt-5", json!({}))).unwrap();
        assert!(cloud.contains("runs local models only") && cloud.contains("openai/gpt-5, is on openai, a cloud provider"), "{cloud}");
        let agent = error(&resolved_opencode_config("ollama/qwen3-coder:30b", json!({"agent": {"build": {"model": "opencode/grok-code"}}}))).unwrap();
        assert!(agent.contains("opencode/grok-code, is on opencode, a cloud provider"), "{agent}");
        let none = error(&resolved_opencode_config("", json!({}))).unwrap();
        assert!(none.contains("names no default model"), "{none}");
        std::fs::write(&answer, "not json").unwrap();
        let unreadable = launch("opencode", &request(&cwd, &program_text, &[])).err().unwrap().to_string();
        assert!(unreadable.contains("could not read the default model"), "{unreadable}");
        // A model among the extra arguments is the task's model: checked, and not read again.
        std::fs::remove_file(&asked).unwrap();
        let cloud_arg = vec!["-m".to_string(), "anthropic/claude-sonnet-4".to_string()];
        let e = launch("opencode", &request(&cwd, &program_text, &cloud_arg)).err().unwrap().to_string();
        assert!(e.contains("anthropic is a cloud provider"), "{e}");
        let local_arg = vec!["--model=mlx/qwen".to_string()];
        let args = launch("opencode", &request(&cwd, &program_text, &local_arg)).unwrap().args;
        assert_eq!(args.iter().filter(|a| a.starts_with("-m") || a.starts_with("--model")).count(), 1, "{args:?}");
        assert!(!asked.exists(), "the configuration was read although the task names a model");
    }

    #[test]
    fn codex_app_server_usage_limit_reply_is_quota_by_its_typed_kind() {
        for account in ["work-chatgpt", "personal-chatgpt"] {
            let lines = limit_fixture(account, "codex/limit.app-server.jsonl");
            assert_eq!(lines[0]["method"], "account/rateLimits/updated", "{account}: the meter goes before the error");
            let errs: Vec<_> = lines.iter().flat_map(|l| errors(parse_codex_app(l))).collect();
            assert_eq!(errs.len(), 2, "{account}: the error notification and turn/completed");
            assert!(errs.iter().all(|(class, _, authority)| class == "quota" && *authority), "{errs:?}");
        }
        // The throttle that ran out of retries is typed by its HTTP status (protocol/src/error.rs:
        // RetryLimit -> responseTooManyFailedAttempts), not as the in-stream rateLimitExceeded.
        let throttle = json!({"method": "turn/completed", "params": {"threadId": "t", "turn": {"id": "u", "status": "failed", "error": {"message": "exceeded retry limit, last status: 429 Too Many Requests, request id: req_redacted", "codexErrorInfo": {"responseTooManyFailedAttempts": {"httpStatusCode": 429}}, "additionalDetails": null, "misalignment": null}}}});
        assert_eq!(errors(parse_codex_app(&throttle))[0].0, "rate_limit");
    }

    #[test]
    fn claude_usage_limit_reply_is_its_limit() {
        for account in ["work-claude", "personal-claude"] {
            let lines = limit_fixture(account, "claude/limit.jsonl");
            assert_eq!(lines.iter().map(|l| l["type"].as_str().unwrap()).collect::<Vec<_>>(), ["system", "rate_limit_event", "assistant", "result"]);
            assert_eq!((&lines[2]["api_error"], &lines[2]["api_error_status"]), (&json!("usage_limit_reached"), &json!(429)));
            let errs: Vec<_> = lines.iter().flat_map(|l| errors(parse_claude(l))).collect();
            // The rejected meter, the assistant's typed refusal and the result that repeats it.
            assert_eq!(errs.iter().map(|e| (e.0.as_str(), e.2)).collect::<Vec<_>>(),
                [("quota", true), ("quota", true), ("quota", true)], "{account}");
            // The refusal's own rate_limit_info is a meter reading too.
            assert!(parse_claude(&lines[2]).iter().any(|n| matches!(n, Norm::Quota(_))));
        }
    }

    /// Claude Code 2.1.332 (its 429 branch for a model that needs usage credits) adds
    /// `api_error_params.rate_limit_info` to `model_requires_usage_credits`, built as
    /// `{status: "rejected", unifiedRateLimitFallbackAvailable: false, isUsingOverage: false, ...}`.
    /// Its schema calls that one refusal's record, so it never becomes the account's meter.
    #[test]
    fn claude_credits_refusal_is_not_the_account_meter() {
        let refusal = json!({"type":"assistant","message":{"content":[{"type":"text","text":"x"}]},
            "error":"rate_limit","is_api_error_message":true,"api_error_status":429,
            "api_error":"model_requires_usage_credits","api_error_params":{"rate_limit_info":{
                "status":"rejected","unifiedRateLimitFallbackAvailable":false,"isUsingOverage":false,"errorCode":"credits_required"}}});
        let norms = parse_claude(&refusal);
        assert!(!norms.iter().any(|n| matches!(n, Norm::Quota(_))), "{norms:?}");
        assert_eq!(errors(norms)[0].0, "credits_required");
    }

    #[test]
    fn claude_rejected_native_meter_is_quota_authority() {
        let norms = parse_claude(&json!({"type":"rate_limit_event","rate_limit_info":{
            "status":"rejected","rateLimitType":"five_hour","resetsAt":1_800_000_000
        }}));
        assert!(norms.iter().any(|norm| matches!(norm, Norm::Quota(_))));
        assert!(norms.iter().any(|norm| matches!(norm, Norm::Error {
            class, semantic_authority: true, ..
        } if class == "quota")));
    }

    /// Owner: limits and errors are recognized from typed fields only. Words that read
    /// like a limit, a sign-in or an outage decide nothing without the typed kind, and stderr is
    /// never a failure.
    #[test]
    fn words_never_decide_a_failure_kind() {
        for words in ["You\u{2019}ve hit your usage limit.", "unexpected status 401 Unauthorized", "429 Too Many Requests",
            "getaddrinfo ENOTFOUND api.openai.com", "HTTP 503 Service Unavailable", "Not logged in \u{b7} Please run /login"] {
            let codex = json!({"method":"error","params":{"error":{"message":words,"codexErrorInfo":"other","additionalDetails":null,"misalignment":null},"willRetry":false,"threadId":"t","turnId":"u"}});
            assert_eq!(errors(parse_codex_app(&codex)), vec![("other".to_string(), words.to_string(), false)]);
            let untyped = json!({"method":"turn/completed","params":{"threadId":"t","turn":{"id":"u","status":"failed","error":{"message":words,"codexErrorInfo":null,"additionalDetails":null,"misalignment":null}}}});
            assert_eq!(errors(parse_codex_app(&untyped))[0].0, "other");
            let claude = json!({"type":"assistant","message":{"content":[{"type":"text","text":words}]},"error":"invalid_request","is_api_error_message":true,"api_error_status":400});
            assert_eq!(errors(parse_claude(&claude))[0].0, "other");
            let result = json!({"type":"result","subtype":"success","is_error":true,"terminal_reason":"api_error","api_error_status":null,"result":words});
            assert_eq!(errors(parse_claude(&result))[0].0, "other");
            for harness in ["claude", "codex-app"] {
                assert_eq!(parse(harness, "e", words), vec![Norm::Text { role: "stderr".into(), text: words.into() }]);
            }
        }
    }

    /// Every failure case of the research (fixtures/harness-errors/README.md cites the source of
    /// each line) is read from its typed fields as cases.json says.
    #[test]
    fn every_researched_failure_case_is_classified_by_its_typed_fields() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/harness-errors");
        let cases: Value = serde_json::from_str(&std::fs::read_to_string(root.join("cases.json")).unwrap()).unwrap();
        for (harness, list) in cases.as_object().unwrap() {
            for (case, spec) in list.as_object().unwrap() {
                let text = std::fs::read_to_string(root.join(spec["file"].as_str().unwrap())).unwrap();
                let lines: Vec<&str> = text.lines().filter(|l| !l.is_empty()).collect();
                let expect = spec["expect"].as_array().unwrap();
                assert_eq!(lines.len(), expect.len(), "{harness}/{case}: one expectation per line");
                for (line, want) in lines.iter().zip(expect) {
                    let v: Value = serde_json::from_str(line).unwrap();
                    let norms = if harness == "claude" { parse_claude(&v) } else { parse_codex_app(&v) };
                    let got = if let Some((class, _, _)) = errors(norms.clone()).last() { format!("error:{class}") }
                        else if let Some(Norm::Retry { status, .. }) = norms.iter().find(|n| matches!(n, Norm::Retry { .. })) {
                            format!("retry:{}", status.map(|s| s.to_string()).unwrap_or_else(|| "null".into())) }
                        else if norms.iter().any(|n| matches!(n, Norm::Quota(_)) || matches!(n, Norm::Usage(u) if u.get("rate_limits").is_some())) { "meter".into() }
                        else { "none".into() };
                    assert_eq!(&got, want.as_str().unwrap(), "{harness}/{case}: {line}");
                }
            }
        }
    }

    #[test]
    fn every_failure_case_has_a_fixture_for_both_harnesses() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/harness-errors");
        let cases: Value = serde_json::from_str(&std::fs::read_to_string(root.join("cases.json")).unwrap()).unwrap();
        for harness in ["codex-app-server", "claude"] {
            for case in ["plan_usage_limit", "spend_cap_or_credits", "throttle", "overloaded", "signed_out",
                "offline", "context_too_long", "model_not_on_plan", "server_error", "usage_meter"] {
                let file = cases[harness][case]["file"].as_str().unwrap_or_else(|| panic!("{harness} has no fixture for {case}"));
                assert!(root.join(file).is_file(), "{harness}/{case}: {file} is missing");
            }
        }
    }

    /// Codex 0.174.0's new `CodexErrorInfo` values (v2/shared.rs lines 76-94 at rust-v0.174.0):
    /// the API spend limits are the account's limit, as 0.165 reported them (`usageLimitExceeded`);
    /// policy-restricted capacity is retried as an overload; an inference hook's denial and a
    /// bio-policy refusal are neither.
    #[test]
    fn codex_0174_error_values_keep_their_typed_class() {
        for (info, class) in [("apiKeySpendLimitExceeded", "quota"), ("projectSpendLimitExceeded", "quota"),
            ("organizationSpendLimitExceeded", "quota"), ("policyCapacityUnavailable", "service_unavailable"),
            ("inferenceHookDenied", "other"), ("bioPolicy", "other")] {
            assert_eq!(codex_error_class(&json!(info)), class, "{info}");
        }
    }

    /// The two notifications 0.174.0 adds (`thread/section/changed`, `thread/search/partial`) are
    /// known and not shown, like every other one Overseer does not show.
    #[test]
    fn codex_0174_notifications_are_known() {
        for method in ["thread/section/changed", "thread/search/partial"] {
            assert_eq!(parse_codex_app(&json!({"method":method,"params":{"threadId":"t"}})), vec![Norm::Ignored], "{method}");
        }
    }

    /// 0.177 adds `thread/sample/textDelta`, the partial answer to a request Overseer never sends.
    #[test]
    fn codex_0177_notifications_are_known() {
        assert_eq!(parse_codex_app(&json!({"method":"thread/sample/textDelta","params":{"requestId":"r","delta":"x"}})), vec![Norm::Ignored]);
    }

    #[test]
    fn notifications_the_pinned_server_lacks_are_kept_raw() {
        assert_eq!(parse_codex_app(&json!({"method":"thread/status/changed","params":{"threadId":"t"}})), vec![Norm::Ignored]);
        assert!(matches!(parse_codex_app(&json!({"method":"future/event","params":{}})).as_slice(), [Norm::Unparsed(_)]));
    }

    #[test]
    fn retry_notices_are_never_failures() {
        let codex = json!({"method":"error","params":{"error":{"message":"Reconnecting... 2/5","codexErrorInfo":{"responseStreamDisconnected":{"httpStatusCode":503}},"additionalDetails":"redacted","misalignment":null},"willRetry":true,"threadId":"t","turnId":"u"}});
        assert_eq!(parse_codex_app(&codex), vec![Norm::Retry { status: Some(503), kind: "service_unavailable".into(), attempt: None, of: None, delay_ms: None, message: "Reconnecting... 2/5".into() }]);
        let claude = json!({"type":"system","subtype":"api_retry","attempt":2,"max_retries":10,"retry_delay_ms":1200,"error_status":null,"error":"unknown","uuid":"u","session_id":"s"});
        assert_eq!(parse_claude(&claude), vec![Norm::Retry { status: None, kind: "unknown".into(), attempt: Some(2), of: Some(10), delay_ms: Some(1200), message: String::new() }]);
    }

    #[test]
    fn forbidden_keys() {
        assert!(forbidden_env("OPENAI_API_KEY"));
        assert!(forbidden_env("anthropic_api_key"));
        assert!(forbidden_env("CLAUDE_CODE_OAUTH_TOKEN"));
        assert!(!forbidden_env("CODEX_HOME"));
    }

    #[test]
    fn base_env_drops_keys() {
        std::env::set_var("OPENAI_API_KEY", "sk-test");
        std::env::set_var("CLAUDECODE", "1");
        let env = base_env("/x/codex");
        assert!(!env.contains_key("OPENAI_API_KEY"));
        assert!(!env.contains_key("CLAUDECODE"));
        assert!(env["PATH"].starts_with("/x:"));
    }

    #[test]
    fn selected_effort_reaches_supported_cli_launches_as_one_argument() {
        for (harness, expected) in [
            ("claude", "--effort"),
            ("opencode", "--variant"),
        ] {
            let launch = launch(harness, &LaunchReq {
                cwd: Path::new("/tmp"), prompt: "work", mods: None, model: Some("fixture-model"),
                effort: Some("medium"), sandbox: Some("workspace-write"), profile_env: BTreeMap::new(),
                resume_session: None, resume_at: None, fork_session: false, program_override: Some("/bin/true"),
                args_override: None, extra_args: &[], permission_mode: None, images: &[], swarm_worker: false, swarm_tools: None, system_preface: None,
            }).unwrap();
            assert_eq!(launch.args.iter().filter(|arg| arg.as_str() == expected).count(), 1,
                "{harness} must receive exactly one selected effort argument: {:?}", launch.args);
            assert!(!launch.args.iter().any(|arg| arg.contains(";")));
        }
        assert!(validate_effort("codex-app", Some("medium;touch /tmp/x")).is_err());
        assert!(validate_effort("generic", Some("medium")).is_err());
    }

    #[test]
    fn result_transform_refuses_a_competing_opencode_output_hook() {
        use sha2::{Digest, Sha256};
        let text = "";
        let snapshot = crate::mods::delivery::TurnMods { saved: json!({
            "text":text,"digest":format!("{:x}",Sha256::digest(text.as_bytes())),
            "transform_private":{"opencode_plugin":"file:///private/plugin.mjs"}
        }) };
        let base = LaunchReq { cwd: Path::new("/tmp"), prompt: text, mods: Some(&snapshot), model: None,
            effort: None, sandbox: Some("workspace-write"), profile_env: BTreeMap::new(), resume_session: None, resume_at: None, fork_session: false,
            program_override: Some("/bin/true"), args_override: None, extra_args: &[],
            permission_mode: None, images: &[], swarm_worker: false, swarm_tools: None, system_preface: None };
        let mut env=BTreeMap::new();env.insert("OPENCODE_CONFIG_CONTENT".into(),json!({"plugin":["file:///other.mjs"]}).to_string());
        let open = LaunchReq { profile_env:env, ..base };
        assert!(launch("opencode", &open).err().unwrap().to_string().contains("conflicts"));
    }

}

#[cfg(test)]
mod turn_option_tests {
    use super::*;

    fn req<'a>(resume: Option<&'a str>, images: &'a [(String, PathBuf)]) -> LaunchReq<'a> {
        LaunchReq { cwd: Path::new("/tmp/w"), prompt: "do it", mods: None, model: Some("gpt-5.6-luna"), sandbox: Some("workspace-write"), profile_env: BTreeMap::new(), resume_session: resume, resume_at: None, fork_session: false, program_override: Some("/bin/echo"),
            args_override: None, extra_args: &[], effort: Some("high"), permission_mode: Some("read-only"), images, swarm_worker: false, swarm_tools: None, system_preface: None }
    }

    /// Owner: a Codex agent is a thread on its account's one app server. The run's
    /// supervisor starts its connection (`overseerd codex-attach <codex> app-server`); every
    /// per-agent setting goes to the thread (`thread/start` `config`), none to the shared process.
    #[test]
    fn codex_agents_connect_to_their_accounts_server_with_per_thread_settings() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("mcp.json");
        std::fs::write(&config, json!({"mcpServers":{"overseer":{"command":"/tmp/overseerd","args":["mcp","--socket","/tmp/socket"]}}}).to_string()).unwrap();
        let allowed = vec!["mcp__overseer__swarm_plan".to_string()];
        let extra = vec!["-c".to_string(), "mcp_servers.overseer.command=\"/tmp/overseerd\"".into(),
            "-c".into(), "mcp_servers.overseer.args=[\"mcp\",\"--socket\",\"/tmp/s\"]".into(), "--oss".into(), "--local-provider".into(), "ollama".into()];
        let mut request = req(None, &[]);
        request.permission_mode = None;
        request.extra_args = &extra;
        let launch_one = launch("codex-app", &request).unwrap();
        assert_eq!(launch_one.program, std::env::current_exe().unwrap().display().to_string());
        let home = crate::paths::data_dir().display().to_string();
        assert_eq!(launch_one.args, ["codex-attach", "--home", home.as_str(), "/bin/echo", "app-server"], "nothing per agent on the process");
        assert_eq!(launch_one.harness_program(), "/bin/echo");
        assert_eq!(launch_one.thread_config, json!({"mcp_servers.overseer.command": "/tmp/overseerd",
            "mcp_servers.overseer.args": ["mcp", "--socket", "/tmp/s"], "model_provider": "ollama"}));
        let mut swarm = req(None, &[]);
        swarm.permission_mode = None;
        swarm.swarm_tools = Some(SwarmTools { config: &config, allowed: &allowed });
        let member = launch("codex-app", &swarm).unwrap();
        assert_eq!(member.args, ["codex-attach", "--home", home.as_str(), "/bin/echo", "app-server"]);
        assert_eq!(member.thread_config["features.multi_agent"], false);
        assert_eq!(member.thread_config["mcp_servers.overseer.required"], true);
        assert_eq!(member.thread_config["mcp_servers.overseer.tools.swarm_plan.approval_mode"], "approve");
        let (config, rest) = codex_thread_overrides(&["-c".into(), "a.b=not toml".into(), "--disable".into(), "x".into(), "--strict-config".into()]).unwrap();
        assert_eq!(Value::Object(config), json!({"a.b": "not toml", "features.x": false}));
        assert_eq!(rest, ["--strict-config"], "a process-level flag stays on the process");
    }

    /// G4: a rewind or fork resumes Claude Code's session at a message as a new session
    /// (`--resume <id> --resume-session-at <uuid> --fork-session`, verified against `claude`
    /// 2.1.311, where the two last flags are hidden from `--help`), and forks a whole Codex session
    /// with `codex exec fork <id>` (codex-cli 0.162.1's `exec fork`, which takes resume's flags).
    #[test]
    fn rewind_and_fork_resume_at_a_message_or_fork_the_whole_session() {
        let mut request = req(Some("s-1"), &[]);
        request.resume_at = Some("m-7");
        request.fork_session = true;
        let claude = launch("claude", &request).unwrap().args;
        let at = claude.iter().position(|a| a == "--resume").unwrap();
        assert_eq!(&claude[at..at + 5], ["--resume", "s-1", "--resume-session-at", "m-7", "--fork-session"]);
        request.resume_at = None;
        let whole = launch("claude", &request).unwrap().args;
        assert!(whole.iter().any(|a| a == "--fork-session") && !whole.iter().any(|a| a == "--resume-session-at"), "{whole:?}");
        request.fork_session = false;
        let plain = launch("claude", &request).unwrap().args;
        assert!(!plain.iter().any(|a| a == "--fork-session" || a == "--resume-session-at"), "{plain:?}");
    }

    /// G4: a main-chain message's id is where a later rewind resumes; a sub-agent's is not.
    #[test]
    fn claude_main_chain_messages_report_their_id() {
        let main = parse_claude(&json!({"type": "assistant", "uuid": "m-1", "parent_tool_use_id": null, "message": {"content": [{"type": "text", "text": "hi"}]}}));
        assert!(matches!(main.first(), Some(Norm::Entry(id)) if id == "m-1"));
        let child = parse_claude(&json!({"type": "assistant", "uuid": "m-2", "parent_tool_use_id": "toolu_1", "message": {"content": [{"type": "text", "text": "hi"}]}}));
        assert!(!child.iter().any(|n| matches!(n, Norm::Entry(_))));
        let tool = parse_claude(&json!({"type": "user", "uuid": "m-3", "message": {"content": [{"type": "tool_result", "tool_use_id": "t", "content": "ok"}]}}));
        assert!(matches!(tool.first(), Some(Norm::Entry(id)) if id == "m-3"));
    }

    /// B2: Overseer's briefing reaches Claude Code as appended system-prompt text, joined with any
    /// Mods guidance, and the user message is the owner's words alone.
    #[test]
    fn overseer_preface_goes_to_claudes_system_prompt_not_the_owners_message() {
        use sha2::{Digest, Sha256};
        let briefing = "[Briefing from Overseer: 1 other agent works in this repository: “Login API” (no area claimed yet). Leave their areas to them.]";
        let mut request = req(None, &[]);
        request.system_preface = Some(briefing);
        let launched = launch("claude", &request).unwrap();
        let at = launched.args.iter().position(|arg| arg == "--append-system-prompt").expect("an appended system prompt");
        assert_eq!(launched.args[at + 1], briefing);
        let sent: Value = serde_json::from_str(launched.initial_stdin.as_deref().unwrap().trim()).unwrap();
        assert_eq!(sent["message"]["content"], "do it", "the user message is the owner's words alone");
        // With Mods guidance: one appended system prompt carrying both, guidance first.
        let guidance = "[Optional Overseer Mods: text guidance]\nUse complete sentences.\n";
        let snapshot = crate::mods::delivery::TurnMods { saved: json!({"text":guidance, "digest":format!("{:x}",Sha256::digest(guidance.as_bytes()))}) };
        request.mods = Some(&snapshot);
        let both = launch("claude", &request).unwrap();
        assert_eq!(both.args.iter().filter(|arg| *arg == "--append-system-prompt").count(), 1, "{:?}", both.args);
        let at = both.args.iter().position(|arg| arg == "--append-system-prompt").unwrap();
        assert_eq!(both.args[at + 1], format!("{guidance}\n\n{briefing}"));
        let sent: Value = serde_json::from_str(both.initial_stdin.as_deref().unwrap().trim()).unwrap();
        assert_eq!(sent["message"]["content"], "do it");
        // No system-prompt channel elsewhere: the daemon puts it ahead of the text instead.
        assert!(system_preface("claude") && !system_preface("codex") && !system_preface("opencode"));
        assert_eq!(crate::daemon::with_preface("do it", Some(guidance), briefing), format!("{guidance}{briefing}\n\ndo it"));
        assert_eq!(crate::daemon::with_preface("do it", None, briefing), format!("{briefing}\n\ndo it"));
        assert_eq!(crate::daemon::with_preface("do it", Some(guidance), ""), format!("{guidance}do it"));
        assert_eq!(crate::daemon::with_preface("do it", None, ""), "do it");
    }

    #[test]
    fn mod_text_preserves_native_mcp_and_read_only_worker_controls() {
        use sha2::{Digest, Sha256};
        let config = PathBuf::from("/tmp/run/mcp-swarm.json");
        let allowed = vec!["mcp__overseer__swarm_result".to_string()];
        let guidance = "[Optional Overseer Mods: text guidance]\nUse complete sentences.\n";
        let snapshot = crate::mods::delivery::TurnMods { saved: json!({"text":guidance,
            "digest":format!("{:x}",Sha256::digest(guidance.as_bytes()))}) };
        let altered = crate::mods::delivery::TurnMods { saved: json!({"text":guidance, "digest":"0"}) };
        for session in [None, Some("session-1")] {
            let mut request = req(session, &[]);
            request.swarm_worker = true;
            request.swarm_tools = Some(SwarmTools { config: &config, allowed: &allowed });
            request.permission_mode = Some("plan");
            let baseline = launch("claude", &request).unwrap();
            request.mods = Some(&snapshot);
            let delivered = launch("claude", &request).unwrap();
            assert_eq!(delivered.program, baseline.program);
            let prompt_at = delivered.args.iter().position(|arg| arg == "--append-system-prompt").unwrap();
            assert_eq!(delivered.args.get(prompt_at + 1).map(String::as_str), Some(guidance));
            let snapshot_at = delivered.args.iter().position(|arg| arg == "--system-prompt-snapshot").unwrap();
            assert_eq!(delivered.args.get(snapshot_at + 1).map(String::as_str), Some("off"));
            // Mod text alone never drops your own settings (only their built-in mod being off does).
            assert!(!delivered.args.iter().any(|arg| arg == "--setting-sources"), "{:?}", delivered.args);
            assert!(!baseline.args.iter().any(|arg| arg == "--setting-sources"));
            let mut without_mods = delivered.args.clone();
            without_mods.drain(snapshot_at..=snapshot_at + 1);
            without_mods.drain(prompt_at..=prompt_at + 1);
            assert_eq!(without_mods, baseline.args);
            assert_eq!(delivered.env, baseline.env);
            assert_eq!(delivered.close_stdin, baseline.close_stdin);
            let sent: Value = serde_json::from_str(delivered.initial_stdin.as_deref().unwrap().trim()).unwrap();
            assert_eq!(sent["message"]["content"], "do it");
            assert_eq!(sent, serde_json::from_str::<Value>(baseline.initial_stdin.as_deref().unwrap().trim()).unwrap());
            request.mods = Some(&altered);
            assert!(launch("claude", &request).err().unwrap().to_string().contains("does not match its digest"));
        }
    }

    /// The owner's explicit `--setting-sources` launch choice wins over "Claude Code: your
    /// settings" being off: the launch carries exactly the owner's one choice.
    #[test]
    fn owner_setting_sources_choice_overrides_mod_isolation_default() {
        use sha2::{Digest, Sha256};
        let guidance = "[Optional Overseer Mods: text guidance]\nUse complete sentences.\n";
        let snapshot = crate::mods::delivery::TurnMods { saved: json!({"text":guidance,
            "digest":format!("{:x}",Sha256::digest(guidance.as_bytes())),
            "plan":{"user_settings":{"enabled":false,"off_route":crate::mods::builtin::CLAUDE_OFF}}}) };
        let extra = ["--setting-sources".into(), "user,project,local".into()];
        let mut request = req(None, &[]);
        request.mods = Some(&snapshot);
        request.extra_args = &extra;
        let args = launch("claude", &request).unwrap().args;
        let choices: Vec<_> = args.windows(2).filter(|pair| pair[0] == "--setting-sources").collect();
        assert_eq!(choices.len(), 1, "{args:?}");
        assert_eq!(choices[0][1], "user,project,local");
        // Without the owner's choice, off is exactly project and local sources.
        request.extra_args = &[];
        let args = launch("claude", &request).unwrap().args;
        let choices: Vec<_> = args.windows(2).filter(|pair| pair[0] == "--setting-sources").collect();
        assert_eq!(choices, vec![&["--setting-sources".to_string(), "project,local".to_string()][..]], "{args:?}");
    }

    fn settings_snapshot(text: &str, enabled: bool, route: Option<&str>) -> crate::mods::delivery::TurnMods {
        use sha2::{Digest, Sha256};
        crate::mods::delivery::TurnMods { saved: json!({"text":text,
            "digest":format!("{:x}",Sha256::digest(text.as_bytes())),
            "plan":{"user_settings":{"enabled":enabled,"off_route":route,"applied":route.is_some() || enabled}}}) }
    }

    /// G7: a run with a text mod and "Claude Code settings" on keeps your user settings.
    /// Before the built-in mods, any mod text added `--setting-sources project,local`.
    #[test]
    fn text_mod_with_claude_settings_on_keeps_user_setting_sources() {
        let guidance = "[Optional Overseer Mods: text guidance]\nUse complete sentences.\n";
        for session in [None, Some("session-1")] {
            let snapshot = settings_snapshot(guidance, true, None);
            let mut request = req(session, &[]);
            request.mods = Some(&snapshot);
            let args = launch("claude", &request).unwrap().args;
            assert!(args.iter().any(|arg| arg == "--append-system-prompt"), "{args:?}");
            assert!(!args.iter().any(|arg| arg == "--setting-sources"), "the harness settings must stay on: {args:?}");
        }
    }

    /// Each harness's built-in on and off map to the exact launch: Claude Code's setting sources,
    /// Codex's settings-off home (start and resume), and no change where off is not applied
    /// (OpenCode), which the plan marks instead.
    #[test]
    fn builtin_settings_on_and_off_map_to_exact_launches_per_harness() {
        let on = settings_snapshot("", true, None);
        let claude_off = settings_snapshot("", false, Some(crate::mods::builtin::CLAUDE_OFF));
        let codex_off = settings_snapshot("", false, Some(crate::mods::builtin::CODEX_OFF));
        let unapplied = settings_snapshot("", false, None);
        let run = |harness: &str, mods: &crate::mods::delivery::TurnMods, resume: Option<&str>| {
            let mut request = req(resume, &[]);
            request.permission_mode = None;
            request.mods = Some(mods);
            launch(harness, &request).unwrap()
        };
        for resume in [None, Some("session-1")] {
            let base = run("claude", &on, resume).args;
            assert!(!base.iter().any(|a| a == "--setting-sources"));
            let off = run("claude", &claude_off, resume).args;
            let at = off.iter().position(|a| a == "--setting-sources").unwrap();
            assert_eq!(off[at + 1], "project,local");
            let mut without = off.clone(); without.drain(at..=at + 1);
            assert_eq!(without, base, "off adds only the setting sources");

            // A route for another harness never leaks into this one.
            assert_eq!(run("claude", &codex_off, resume).args, run("claude", &on, resume).args);
        }
        // Codex: off attaches the agent to a server on a home with only the login and sessions.
        for resume in [None, Some("session-1")] {
            let base = run("codex-app", &on, resume).args;
            assert!(!base.iter().any(|a| a == "--settings-off"), "{base:?}");
            let off = run("codex-app", &codex_off, resume).args;
            let at = off.iter().position(|a| a == "--settings-off").unwrap();
            let mut without = off.clone(); without.remove(at);
            assert_eq!(without, base, "off adds only the settings-off home");
            assert_eq!(run("codex-app", &claude_off, resume).args, base, "another harness's route never leaks");
        }
        for harness in ["opencode", "opencode-serve"] {
            let on_launch = run(harness, &on, None);
            let off_launch = run(harness, &unapplied, None);
            assert_eq!(on_launch.args, off_launch.args, "{harness}");
            assert_eq!(on_launch.env, off_launch.env, "{harness}");
        }
    }

    #[test]
    fn swarm_worker_disables_native_claude_delegation_on_initial_and_resumed_turns() {
        for session in [None, Some("session-1")] {
            let mut request = req(session, &[]);
            request.swarm_worker = true;
            let launch = launch("claude", &request).unwrap();
            assert!(launch.args.windows(2).any(|a| a == ["--disallowedTools", "Agent,Task"]),
                "native delegation was not disabled: {:?}", launch.args);
        }
    }

    /// AC-337: nothing a harness runs waits on a terminal nobody watches, and `opencode run`
    /// never offers a question it has no way to ask.
    #[test]
    fn harness_commands_never_wait_on_a_terminal() {
        let mut request = req(None, &[]);
        request.permission_mode = None;
        for harness in ["claude", "codex-app", "opencode"] {
            let l = launch(harness, &request).unwrap();
            for (key, value) in NON_INTERACTIVE {
                assert_eq!(l.env.get(*key).map(String::as_str), Some(*value), "{harness} {key}");
            }
        }
        let opencode = launch("opencode", &request).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&opencode.env["OPENCODE_CONFIG_CONTENT"]).unwrap()["permission"]["question"], "deny");
        let mut own = req(None, &[]);
        own.profile_env.insert("OPENCODE_CONFIG_CONTENT".into(), json!({"permission": {"question": "allow", "bash": "ask"}}).to_string());
        let kept: Value = serde_json::from_str(&launch("opencode", &own).unwrap().env["OPENCODE_CONFIG_CONTENT"]).unwrap();
        assert_eq!(kept["permission"], json!({"question": "allow", "bash": "ask"}), "the owner's own rule stands");
    }

    #[test]
    fn a_claude_mcp_server_that_needs_a_sign_in_is_said() {
        let init = json!({"type": "system", "subtype": "init", "session_id": "s1", "model": "m",
            "mcp_servers": [{"name": "linear", "status": "needs-auth"}, {"name": "github", "status": "connected"}]});
        let declined: Vec<String> = parse("claude", "o", &init.to_string()).into_iter()
            .filter_map(|n| match n { Norm::Declined { text } => Some(text), _ => None }).collect();
        assert_eq!(declined.len(), 1, "{declined:?}");
        assert!(declined[0].contains("MCP server linear needs you to sign in"), "{declined:?}");
    }

    #[test]
    fn opencode_run_refusing_a_permission_by_itself_is_said() {
        let Some(Norm::Declined { text }) = opencode_auto_rejected("\u{1b}[93m\u{1b}[1m! \u{1b}[0mpermission requested: bash (git push origin main); auto-rejecting") else { panic!("not recognised") };
        assert!(text.contains("permission to use bash for git push origin main") && text.contains("refused it by itself"), "{text}");
        assert!(matches!(parse("opencode", "e", "! permission requested: edit (src/a.rs); auto-rejecting").as_slice(), [Norm::Declined { .. }]));
        assert!(opencode_auto_rejected("permission requested: bash (ls)").is_none());
    }

    #[test]
    fn swarm_worker_accepts_controlled_native_transports_only() {
        let mut request = req(None, &[]);
        request.swarm_worker = true;
        // Codex's sub-agents are off for this agent's thread only: its account's process is shared.
        let codex = launch("codex-app", &request).unwrap();
        assert_eq!(codex.thread_config["features.multi_agent"], false, "{:?}", codex.thread_config);
        assert!(!codex.args.iter().any(|a| a.contains("multi_agent")), "{:?}", codex.args);
        let opencode = launch("opencode", &request).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&opencode.env["OPENCODE_CONFIG_CONTENT"])
            .unwrap()["tools"]["task"], false);
        assert!(launch("codex", &request).is_err(), "Codex runs only on its app server");
    }

    #[test]
    fn a_read_only_swarm_worker_has_its_write_tools_denied() {
        let config = PathBuf::from("/tmp/run/mcp-swarm.json");
        let allowed = vec!["mcp__overseer__swarm_result".to_string()];
        let mut request = req(None, &[]);
        request.swarm_worker = true;
        request.swarm_tools = Some(SwarmTools { config: &config, allowed: &allowed });
        request.permission_mode = Some("plan");
        let args = launch("claude", &request).unwrap().args;
        assert!(args.windows(2).any(|a| a == ["--permission-mode", "plan"]), "{args:?}");
        assert!(args.windows(2).any(|a| a == ["--disallowedTools", "Agent,Task,Bash,BashOutput,KillShell,Edit,Write,MultiEdit,NotebookEdit,WebFetch,WebSearch"]),
            "{args:?}");
        request.permission_mode = None;
        let args = launch("claude", &request).unwrap().args;
        assert!(args.windows(2).any(|a| a == ["--disallowedTools", "Agent,Task"]), "{args:?}");

        // Codex's read-only sandbox is the thread's and turn's (daemon), its sub-agents off the thread's.
        request.swarm_tools = None;
        let codex = launch("codex-app", &request).unwrap();
        assert_eq!(codex.thread_config["features.multi_agent"], false, "{:?}", codex.thread_config);
    }

    #[test]
    fn swarm_tools_give_claude_its_mcp_tools_and_deny_native_delegation() {
        let config = PathBuf::from("/tmp/run/mcp-swarm.json");
        let allowed = vec!["mcp__overseer__swarm_plan".to_string(), "mcp__overseer__swarm_dispatch".to_string()];
        for session in [None, Some("session-1")] {
            let mut request = req(session, &[]);
            request.swarm_tools = Some(SwarmTools { config: &config, allowed: &allowed });
            let args = launch("claude", &request).unwrap().args;
            assert!(args.windows(2).any(|a| a == ["--disallowedTools", "Agent,Task"]), "{args:?}");
            assert!(args.windows(2).any(|a| a == ["--mcp-config", "/tmp/run/mcp-swarm.json"]), "{args:?}");
            assert!(args.iter().any(|a| a == "--strict-mcp-config"), "{args:?}");
            assert!(args.windows(2).any(|a| a == ["--allowedTools", "mcp__overseer__swarm_plan,mcp__overseer__swarm_dispatch"]), "{args:?}");
        }
        let mut request = req(None, &[]);
        request.swarm_tools = Some(SwarmTools { config: &config, allowed: &allowed });
        for harness in ["gemini", "opencode-serve"] {
            assert!(launch(harness, &request).err().unwrap().to_string().contains("not supported"), "{harness}");
        }
        let extra = ["--allowedTools".into(), "Agent".into()];
        request.extra_args = &extra;
        assert!(launch("claude", &request).err().unwrap().to_string().contains("cannot override its tools"));
    }


    #[test]
    fn swarm_tools_give_opencode_private_mcp_and_disable_task_delegation() {
        let dir = tempfile::tempdir().unwrap();
        let capability = dir.path().join("member.cap");
        std::fs::write(&capability, "0123456789abcdef0123456789abcdef").unwrap();
        let config = dir.path().join("mcp.json");
        std::fs::write(&config, json!({"mcpServers":{"overseer":{
            "command":"/tmp/overseerd","args":["mcp","--socket","/tmp/socket",
                "--capability-file",capability]
        }}}).to_string()).unwrap();
        let allowed = vec!["mcp__overseer__swarm_plan".to_string()];
        let mut request = req(None, &[]);
        request.swarm_tools = Some(SwarmTools { config: &config, allowed: &allowed });
        let launch = launch("opencode", &request).unwrap();
        let inline: Value = serde_json::from_str(&launch.env["OPENCODE_CONFIG_CONTENT"]).unwrap();
        assert_eq!(inline["tools"]["task"], false);
        assert_eq!(inline["mcp"]["overseer"]["enabled"], true);
        let command = inline["mcp"]["overseer"]["command"].as_array().unwrap();
        assert!(command.iter().any(|arg| arg == "--capability-file"), "{command:?}");
        assert!(!launch.args.iter().any(|arg| arg.contains("0123456789abcdef0123456789abcdef")));
        assert!(!launch.env["OPENCODE_CONFIG_CONTENT"].contains("0123456789abcdef0123456789abcdef"));
    }

    #[test]
    fn swarm_worker_cannot_override_delegation_deny_with_extra_arguments() {
        let mut request = req(None, &[]);
        request.swarm_worker = true;
        let extra = ["--allowedTools".into(), "Agent".into()];
        request.extra_args = &extra;
        assert!(launch("claude", &request).err().unwrap().to_string()
            .contains("cannot override native delegation controls"));
    }


    #[test]
    fn turn_options_are_checked_per_harness() {
        assert!(check_turn_options("claude", Some("max"), Some("acceptEdits"), 1).is_ok());
        assert!(check_turn_options("codex-app", Some("high"), Some("read-only"), 2).is_ok());
        assert!(check_turn_options("codex-app", None, Some("acceptEdits"), 0).is_err(), "the thread's policy, not a turn's");
        assert!(check_turn_options("claude", Some("ludicrous"), None, 0).is_err());
        assert!(check_turn_options("claude", None, Some("bypassPermissions"), 0).is_err(), "never bypass permissions");
        assert!(check_turn_options("opencode", Some("high"), None, 0).is_err());
        assert!(check_turn_options("generic", None, None, 1).is_err());
    }
}

#[cfg(test)]
mod always_allow_tests {
    use super::*;

    #[test]
    fn claude_suggestions_become_a_named_session_rule() {
        let offer = claude_always(&json!([{"type": "addRules", "rules": [{"toolName": "Bash", "ruleContent": "npm test:*"}], "behavior": "allow", "destination": "session"}])).unwrap();
        assert_eq!(offer["label"], "Bash(npm test:*) · this session");
        assert!(claude_always(&json!([])).is_none() && claude_always(&Value::Null).is_none());
        let line = permission_reply_always("claude", "req", true, &json!({"command": "npm test"}), "", Some(&offer)).unwrap();
        let v: Value = serde_json::from_str(line.trim()).unwrap();
        assert_eq!(v["response"]["response"]["updatedPermissions"][0]["rules"][0]["ruleContent"], "npm test:*");
        // Allow once and Deny are unchanged; a deny never carries the rule.
        let deny: Value = serde_json::from_str(permission_reply_always("claude", "req", false, &json!({}), "no", Some(&offer)).unwrap().trim()).unwrap();
        assert_eq!(deny["response"]["response"]["behavior"], "deny");
        assert!(deny["response"]["response"].get("updatedPermissions").is_none());
    }

    fn grant_context() -> NativeGrantContext<'static> {
        NativeGrantContext { harness:"claude", run_id:"private-owner-run",
            native_id:Some("private-native-session"), process_generation:1 }
    }

    fn write_offer() -> Value {
        claude_always(&json!([{"type":"addRules","rules":[{"toolName":"Write"}],
            "behavior":"allow","destination":"session"}])).unwrap()
    }

    #[test]
    fn ac274_replay_qualifies_complete_native_tool_wide_rules_only() {
        let offer = write_offer();
        assert!(native_session_grant(&grant_context(), "Write", &json!({}), &offer).unwrap().host_replay_qualified);
        for (field, value) in [("type",json!("replaceRules")), ("behavior",json!("deny")),
            ("destination",json!("userSettings")), ("unexpected",json!(true))] {
            let mut changed = offer.clone();
            changed["suggestions"][0][field] = value;
            assert!(!native_session_grant(&grant_context(), "Write", &json!({}), &changed).unwrap().host_replay_qualified, "{changed}");
        }
        for rules in [json!([]), json!([{"toolName":"Read"}]),
            json!([{"toolName":"Write","ruleContent":"docs/*"}]),
            json!([{"toolName":"Write","ruleContent":null}]),
            json!([{"toolName":"Write","unexpected":true}]),
            json!([{"toolName":"Write"},{"toolName":"Read"}])] {
            let mut changed = offer.clone(); changed["suggestions"][0]["rules"] = rules;
            assert!(!native_session_grant(&grant_context(), "Write", &json!({}), &changed).unwrap().host_replay_qualified, "{changed}");
        }
    }

    #[test]
    fn ac274_grant_digest_canonicalizes_objects_and_preserves_array_scope() {
        let context = grant_context();
        let a: Value = serde_json::from_str(r#"{"suggestions":[{"type":"addRules","rules":[{"toolName":"Write"}],"behavior":"allow","destination":"session"}]}"#).unwrap();
        let b: Value = serde_json::from_str(r#"{"suggestions":[{"destination":"session","behavior":"allow","rules":[{"toolName":"Write"}],"type":"addRules"}]}"#).unwrap();
        let first = native_session_grant(&context,"Write",&json!({"file_path":"one.txt"}),&a).unwrap();
        assert_eq!(first,native_session_grant(&context,"Write",&json!({"file_path":"two.txt"}),&b).unwrap(),"a native tool-wide rule covers different file inputs");
        let mut ordered = a.clone(); ordered["suggestions"][0]["rules"] = json!([{"toolName":"Write"},{"toolName":"Read"}]);
        let mut reversed = ordered.clone(); reversed["suggestions"][0]["rules"] = json!([{"toolName":"Read"},{"toolName":"Write"}]);
        assert_ne!(native_session_grant(&context,"Write",&Value::Null,&ordered).unwrap().digest,
            native_session_grant(&context,"Write",&Value::Null,&reversed).unwrap().digest,"array matching remains conservative");
        let mut changed = a; changed["suggestions"][0]["behavior"] = json!("deny");
        assert_ne!(first.digest,native_session_grant(&context,"Write",&Value::Null,&changed).unwrap().digest);
    }

    #[test]
    fn ac274_grant_identity_requires_actual_owner_session_and_generation() {
        let context = grant_context(); let offer = write_offer();
        let first = native_session_grant(&context,"Write",&json!({}),&offer).unwrap();
        for changed in [NativeGrantContext { run_id:"other-owner",..context },
            NativeGrantContext { native_id:Some("other-session"),..context },
            NativeGrantContext { process_generation:2,..context }] {
            let spoofed = json!({"run_id":context.run_id,"session_id":context.native_id,"process_generation":1});
            assert_ne!(first.digest,native_session_grant(&changed,"Write",&spoofed,&offer).unwrap().digest,"input cannot overwrite daemon context");
        }
        for invalid in [NativeGrantContext { run_id:"",..context },
            NativeGrantContext { native_id:None,..context },
            NativeGrantContext { native_id:Some(""),..context },
            NativeGrantContext { process_generation:0,..context }] {
            assert!(native_session_grant(&invalid,"Write",&json!({}),&offer).is_none());
        }
    }

    #[test]
    fn ac274_codex_records_only_a_digest_and_keeps_native_cache_authority() {
        let context = NativeGrantContext { harness:"codex-app",..grant_context() };
        let input = json!({"command":"touch approved.txt","token":"secret-grant-sentinel"});
        let grant = native_session_grant(&context,"command: touch approved.txt",&input,&json!({"label":"this command"})).unwrap();
        assert!(!grant.host_replay_qualified);
        assert_eq!(grant.digest.len(),64);
        let public = serde_json::to_value(&grant).unwrap().to_string();
        for private in ["secret-grant-sentinel","private-native-session","private-owner-run","touch approved.txt"] {
            assert!(!public.contains(private),"only nonsecret classification and digest persist: {public}");
        }
        let mut changed = input; changed["token"] = json!("different-secret");
        assert_ne!(grant.digest,native_session_grant(&context,"command: touch approved.txt",&changed,&json!({})).unwrap().digest);
    }

    #[test]
    fn ac274_native_suppression_hides_the_claude_always_offer() {
        let request = json!({"type":"control_request","request_id":"veto","request":{
            "subtype":"can_use_tool","tool_name":"Write","input":{},
            "permission_suggestions":[{"type":"addRules","rules":[{"toolName":"Write"}],"behavior":"allow","destination":"session"}],
            "suppress_always_allow_rule":true
        }});
        let norms = parse_claude(&request);
        let Some(Norm::Permission { always, .. }) = norms.first() else { panic!("{norms:?}") };
        assert!(always.is_none(), "native veto suppresses the host Always choice: {norms:?}");
        for flag in [Value::Null, json!(false)] {
            let mut ordinary = request.clone();
            if flag.is_null() { ordinary["request"].as_object_mut().unwrap().remove("suppress_always_allow_rule"); }
            else { ordinary["request"]["suppress_always_allow_rule"] = flag; }
            let ordinary = parse_claude(&ordinary);
            assert!(matches!(ordinary.first(), Some(Norm::Permission { always: Some(_), .. })), "an absent/false veto preserves the native offer: {ordinary:?}");
        }
    }

    #[test]
    fn codex_command_approvals_offer_accept_for_session() {
        let norms = parse_codex_app(&json!({"id": 7, "method": "item/commandExecution/requestApproval", "params": {"command": "npm test"}}));
        let Some(Norm::Permission { always: Some(offer), .. }) = norms.first() else { panic!("{norms:?}") };
        let line = permission_reply_always("codex-app", "7", true, &json!({}), "", Some(offer)).unwrap();
        assert!(line.contains("\"acceptForSession\""), "{line}");
        assert!(permission_reply("codex-app", "7", true, &json!({}), "").unwrap().contains("\"accept\""));
    }
}

// Baseline RED used the legacy boundary (four failures, one control). These same
// frozen inputs/expected responses now exercise the deliberately unconnected codec.
#[cfg(test)]
mod ac274_native_vectors {
    use super::*;

    fn vector(name: &str) -> Value {
        let all: Vec<Value> = serde_json::from_str(include_str!("../../fixtures/transcripts/ac274/native-vectors.json")).unwrap();
        all.into_iter().find(|case| case["name"] == name).unwrap()
    }

    #[test]
    fn ac274_capability_inventory_names_exact_current_versions_and_browser_limits() {
        let codex = capabilities_for("codex-app", Some("codex-cli 0.164.0-alpha.11.1"));
        assert_eq!(codex["installed_version"], "codex-cli 0.164.0-alpha.11.1");
        assert_eq!(codex["native_pending_requests"], "qualified typed codec (codex-0.164.0-alpha.11.1)");
        assert!(codex["browser"].as_str().unwrap().contains("no built-in"));
        assert!(codex["external_authorization"].as_str().unwrap().contains("stays pending"));

        let claude = capabilities_for("claude", Some("2.1.306 (Claude Code)"));
        assert_eq!(claude["installed_version"], "2.1.306 (Claude Code)");
        assert_eq!(claude["native_pending_requests"], "qualified typed codec (claude-2.1.306)");
        assert!(claude["browser"].as_str().unwrap().contains("remain unqualified"));

        for (harness, version, protocol) in [
            ("codex-app", "codex-cli 0.165.0-alpha.1.2", "codex-0.165.0-alpha.1.2"),
            ("codex-app", "codex-cli 0.174.0", "codex-0.174.0"),
            ("codex-app", "codex-cli 0.177.4", "codex-0.177.4"),
            ("claude", "2.1.311 (Claude Code)", "claude-2.1.311"),
            ("claude", "2.1.332 (Claude Code)", "claude-2.1.332"),
        ] {
            assert_eq!(capabilities_for(harness, Some(version))["native_pending_requests"],
                format!("qualified typed codec ({protocol})"));
        }

        for (harness, version) in [
            ("codex-app", "codex-cli 0.164.0-alpha.11.2"),
            ("claude", "2.1.307 (Claude Code)"),
            ("codex-app", "codex-cli 0.165.0-alpha.1.3"),
            ("codex-app", "codex-cli 0.174.0-alpha.9"),
            ("codex-app", "codex-cli 0.174.1"),
            ("codex-app", "codex-cli 0.177.3"),
            ("claude", "2.1.312 (Claude Code)"),
            ("claude", "2.1.337 (Claude Code)"),
        ] {
            assert_eq!(
                capabilities_for(harness, Some(version))["native_pending_requests"],
                "unqualified for this exact installed version"
            );
        }
    }

    fn typed_reply_with(
        case: &Value,
        protocol: native_requests::Protocol,
    ) -> Result<Value, native_requests::CodecError> {
        use native_requests::*;
        let message = decode(protocol, &case["request"])?;
        match message {
            NativeMessage::Owner(request) => {
                let answer: Answer = serde_json::from_value(case["answer"].clone()).map_err(|_|CodecError::WrongAnswer)?;
                encode(&request, request.context(), &answer)
            }
            NativeMessage::Machine { .. } => Err(CodecError::Machine),
            NativeMessage::Unsupported(_) => Err(CodecError::Unsupported),
            NativeMessage::Resolved { .. } => Err(CodecError::WrongAnswer),
        }
    }

    fn typed_reply(case: &Value) -> Result<Value, native_requests::CodecError> {
        use native_requests::*;
        let protocol = match case["harness"].as_str().unwrap() {
            "codex-app" => Protocol::Codex0158,
            "claude" => Protocol::Claude21288,
            _ => return Err(CodecError::Unsupported),
        };
        typed_reply_with(case, protocol)
    }

    #[test]
    fn ac274_current_installed_versions_preserve_every_frozen_answer_boundary() {
        use native_requests::*;
        let cases: Vec<Value> = serde_json::from_str(include_str!(
            "../../fixtures/transcripts/ac274/native-vectors.json"
        ))
        .unwrap();
        let mut compared = 0;
        for case in cases.iter().filter(|case| case.get("answer").is_some()) {
            let versions = if case["harness"] == "claude" {
                vec![Protocol::Claude21306, Protocol::Claude21311, Protocol::Claude21332]
            } else {
                vec![Protocol::Codex0164, Protocol::Codex0165, Protocol::Codex0174, Protocol::Codex0177]
            };
            for current in versions {
                assert_eq!(
                    typed_reply_with(case, current),
                    typed_reply(case),
                    "qualified codec diverged for {}",
                    case["name"]
                );
                compared += 1;
            }
        }
        assert_eq!(compared, 399);
    }

    #[test]
    fn ac274_legacy_decisions_match_the_installed_method_schema() {
        // Aliasing legacy methods to v2 accept/decline silently emits the wrong protocol.
        for method in ["execCommandApproval", "applyPatchApproval"] {
            for choice in ["allow", "deny"] {
                let case = vector(&format!("legacy_{method}_{choice}"));
                assert_eq!(typed_reply(&case).unwrap(), case["response"], "{}", case["name"]);
            }
        }
    }

    #[test]
    fn ac274_permission_grant_has_required_profile_and_explicit_scope() {
        // A generic decision object is never a granted-permissions response.
        let case = vector("permissions_turn");
        let response = typed_reply(&case).unwrap();
        assert_eq!(response, case["response"], "required permissions/scope were lost");
    }

    #[test]
    fn ac274_invalid_native_ids_never_become_pending_permissions() {
        // Fractional, bool, aggregate and unsigned-over-int64 IDs cannot acquire authority.
        let all: Vec<Value> = serde_json::from_str(include_str!("../../fixtures/transcripts/ac274/native-vectors.json")).unwrap();
        for case in all.iter().filter(|case| case["reject"] == "invalid_native_id") {
            assert!(matches!(native_requests::decode(native_requests::Protocol::Codex0158, &case["request"]),
                Err(native_requests::CodecError::InvalidId)), "invalid native identity: {}", case["name"]);
        }
    }

    #[test]
    fn ac274_malformed_claude_secret_flag_is_rejected_fail_closed() {
        let mut case = vector("claude_question_text");
        case["request"]["request"]["input"]["questions"][0]["isSecret"] = json!("true");
        assert!(matches!(
            native_requests::decode(
                native_requests::Protocol::Claude21288,
                &case["request"],
            ),
            Err(native_requests::CodecError::Malformed)
        ),
            "a malformed secret flag must never downgrade to visible text",
        );
    }

    #[test]
    fn ac274_command_offer_does_not_invent_session_authority() {
        // Only native offered choices can authorize session policy; a display label is not an offer.
        let case = vector("unoffered_acceptForSession");
        assert_eq!(typed_reply(&case), Err(native_requests::CodecError::Unoffered));
    }

    #[test]
    fn ac274_integer_and_string_ids_round_trip_without_conflation() {
        let integer = vector("raw_id_integer_7");
        let string = vector("raw_id_string_7");
        assert_ne!(integer["request"]["id"], string["request"]["id"]);
        for name in ["raw_id_integer_7", "raw_id_string_7", "raw_id_-9223372036854775808", "raw_id_9223372036854775807"] {
            let case = vector(name);
            assert_eq!(typed_reply(&case).unwrap()["id"], case["request"]["id"]);
        }
    }
    #[test]
    fn ac274_every_frozen_vector_has_exact_native_response_or_no_success() {
        use native_requests::*;
        let cases: Vec<Value> = serde_json::from_str(include_str!("../../fixtures/transcripts/ac274/native-vectors.json")).unwrap();
        assert_eq!(cases.len(), 108);
        let mut responses = 0;
        for case in cases {
            if case.get("answer").is_none() {
                let protocol = if case["harness"] == "claude" {Protocol::Claude21288} else {Protocol::Codex0158};
                assert!(matches!(decode(protocol, &case["request"]),Ok(NativeMessage::Resolved { .. })),"{}",case["name"]);
            } else if case.get("reject").is_some() {
                assert!(typed_reply(&case).is_err(),"refused vector emitted success: {}",case["name"]);
            } else {
                assert_eq!(typed_reply(&case).unwrap_or_else(|e|panic!("{}: {e:?}",case["name"])),case["response"],"{}",case["name"]);
                responses += 1;
            }
        }
        assert_eq!(responses, 59);
    }

    #[test]
    fn ac274_private_envelopes_preserve_context_without_debugging_secrets() {
        use native_requests::*;
        let mut case = vector("claude_allow_once");
        case["request"]["request"]["input"]["content"] = json!("opaque-secret-fixture");
        let message = decode(Protocol::Claude21288,&case["request"]).unwrap();
        assert!(!format!("{message:?}").contains("opaque-secret-fixture"));
        let NativeMessage::Owner(request) = message else {panic!("not owner request")};
        assert_eq!(request.envelope(), &case["request"]);
        assert!(request.default_to_no());
        assert_eq!(request.context().tool_use.as_deref(),Some("tool-fixture"));
        let mut other=request.context().clone();other.turn=Some("other-turn".into());
        let answer:Answer=serde_json::from_value(case["answer"].clone()).unwrap();
        assert_eq!(encode(&request,&other,&answer),Err(CodecError::StaleContext));
        let command=vector("command_network_accept");
        let NativeMessage::Owner(command)=decode(Protocol::Codex0158,&command["request"]).unwrap() else {panic!("not command")};
        assert_eq!(command.context().approval.as_deref(),Some("approval-network"));
        assert_eq!(command.context().environment.as_deref(),Some("environment-fixture"));
    }

    #[test]
    fn ac274_native_families_and_machine_requests_remain_distinct() {
        use native_requests::*;
        let cases:Vec<Value>=serde_json::from_str(include_str!("../../fixtures/transcripts/ac274/native-vectors.json")).unwrap();
        for case in cases.iter().filter(|case|case.get("request_schema").is_some() || case["harness"]=="claude") {
            let protocol=if case["harness"]=="claude" {Protocol::Claude21288} else {Protocol::Codex0158};
            let message=decode(protocol,&case["request"]).unwrap_or_else(|e|panic!("{}: {e:?}",case["name"]));
            match message {
                NativeMessage::Owner(request)=>{
                    let family=match case["family"].as_str().unwrap() {
                        "legacy_command"=>Family::LegacyCommand,"legacy_file"=>Family::LegacyFile,"command"=>Family::Command,
                        "file"=>Family::File,"permissions"=>Family::Permissions,"questions"=>Family::Questions,"tool"=>Family::Tool,
                        "elicitation"=>{
                            let p=if protocol==Protocol::Codex0158 {&case["request"]["params"]} else {&case["request"]["request"]};
                            match p["mode"].as_str().unwrap(){"form"=>Family::Form,"url"=>Family::Url,"openai/userVerification"=>Family::Verification,
                                "openai/form"|"openaiForm"=>Family::ExternalForm,other=>panic!("unknown {other}")}
                        },other=>panic!("wrong owner family {other}")
                    };
                    assert_eq!(request.family(),family,"{}",case["name"]);
                    assert_eq!(request.envelope(),&case["request"]);
                }
                NativeMessage::Machine {request,..}=>{
                    assert_eq!(case["family"],"machine");assert_eq!(request.value(),&case["request"]);
                }
                NativeMessage::Unsupported(request)=>{
                    assert_eq!(case["family"],"unsupported");assert_eq!(request.value(),&case["request"]);
                }
                NativeMessage::Resolved {..}=>assert_eq!(case["family"],"resolved"),
            }
        }
        let unknown=vector("elicitation_unknown_mode");
        assert!(matches!(decode(Protocol::Codex0158,&unknown["request"]),Ok(NativeMessage::Unsupported(_))));
    }

    #[test]
    fn ac274_current_request_inventory_is_fully_classified_and_vectored() {
        use native_requests::*;
        use std::collections::BTreeMap;
        let inventory: Value = serde_json::from_str(include_str!(
            "../../fixtures/transcripts/ac274/current-request-inventory.json"
        )).unwrap();
        let vectors: Vec<Value> = serde_json::from_str(include_str!(
            "../../fixtures/transcripts/ac274/native-vectors.json"
        )).unwrap();
        for (provider, protocol) in [
            ("codex", Protocol::Codex0165),
            ("claude", Protocol::Claude21311),
        ] {
            let expected: BTreeMap<String, String> = serde_json::from_value(
                inventory[provider]["requests"].clone()).unwrap();
            let mut covered = BTreeMap::new();
            for case in &vectors {
                let belongs = if provider == "codex" {
                    case["harness"] == "codex-app" && case["request"].get("id").is_some()
                } else {
                    case["harness"] == "claude"
                };
                if !belongs { continue; }
                let request = &case["request"];
                let name = if provider == "codex" {
                    request["method"].as_str()
                } else {
                    request["request"]["subtype"].as_str()
                };
                let Some(name) = name else { continue; };
                if !expected.contains_key(name) { continue; }
                let Ok(message) = decode(protocol, request) else { continue; };
                let disposition = match message {
                    NativeMessage::Owner(_) => "owner",
                    NativeMessage::Machine { .. } => "machine",
                    NativeMessage::Unsupported(_) => "unsupported_owner",
                    NativeMessage::Resolved { .. } => "resolved",
                };
                // An inventoried owner method may still contain a deliberately
                // unsupported mode (for example a future elicitation kind).
                // Require a qualified vector for the inventory disposition;
                // the existing vector suite separately proves fail-closed modes.
                if disposition == expected[name] {
                    covered.insert(name.to_owned(), disposition.to_owned());
                }
            }
            assert_eq!(covered, expected, "{provider} inventory has an unvectored request");
        }
    }

    #[test]
    fn ac274_unqualified_form_schema_can_decline_but_cannot_accept() {
        use native_requests::*;
        let mut case=vector("claude_elicitation_form_decline");
        case["request"]["request"]["requested_schema"]["properties"]["label"]["format"]=json!("email");
        assert_eq!(typed_reply(&case).unwrap(),case["response"]);
        case["answer"]=json!({"kind":"elicitation","action":"accept","content":{"label":"fixture@example.test","confirmed":true}});
        assert_eq!(typed_reply(&case),Err(CodecError::Unqualified));
    }

    #[test]
    fn ac274_claude_form_rejects_malformed_integer_limits_without_ignoring_them() {
        use native_requests::*;
        let overflow:Value=serde_json::from_str("18446744073709551616").unwrap();
        let invalid=[json!(-1),json!(1.5),overflow,json!("1"),Value::Null,json!(false)];
        for field in ["minLength","maxLength","minItems","maxItems"] {
            for limit in &invalid {
                let mut case=vector("claude_form_accept");
                let array=field.ends_with("Items");
                let property=if array {"labels"} else {"label"};
                let mut schema=if array {json!({"type":"array","items":{"type":"string"}})} else {json!({"type":"string"})};
                schema[field]=limit.clone();
                case["request"]["request"]["requested_schema"]["properties"][property]=schema;
                if array {case["answer"]["content"]["labels"]=json!(["fixture"]);}
                assert_eq!(typed_reply(&case),Err(CodecError::Unqualified),"{field}={limit} was ignored");
            }
        }
        // Preserve the exact finite valid constraints: rejecting every limit is not a fix.
        for (field,limit) in [("minLength",0u64),("minLength",3),("maxLength",8),("maxLength",u64::MAX),
            ("minItems",0),("minItems",1),("maxItems",2),("maxItems",u64::MAX)] {
            let mut case=vector("claude_form_accept");
            let array=field.ends_with("Items");
            let property=if array {"labels"} else {"label"};
            let mut schema=if array {json!({"type":"array","items":{"type":"string"}})} else {json!({"type":"string"})};
            schema[field]=json!(limit);
            case["request"]["request"]["requested_schema"]["properties"][property]=schema;
            if array {case["answer"]["content"]["labels"]=json!(["fixture"]);}
            assert_eq!(typed_reply(&case).unwrap_or_else(|e|panic!("valid {field}={limit}: {e:?}"))["response"]["response"]["content"],case["answer"]["content"]);
        }
    }

    fn numeric_form_case(field:&str,bound:Value,value:Value)->Value {
        let mut case=vector("claude_form_accept");
        let mut rule=json!({"type":"number"});rule[field]=bound;
        case["request"]["request"]["requested_schema"]["properties"]["count"]=rule;
        case["answer"]["content"]["count"]=value;
        case
    }

    #[test]
    fn ac274_numeric_form_bounds_compare_integral_limits_exactly() {
        use native_requests::*;
        let pairs=[
            ("minimum",json!(9007199254740993u64),json!(9007199254740992u64)),
            ("maximum",json!(9007199254740992u64),json!(9007199254740993u64)),
            ("minimum",json!(-9007199254740992i64),json!(-9007199254740993i64)),
            ("maximum",json!(-9007199254740993i64),json!(-9007199254740992i64)),
            ("minimum",json!(u64::MAX),json!(u64::MAX-1)),
            ("maximum",json!(u64::MAX-1),json!(u64::MAX)),
            ("minimum",json!(i64::MIN+1),json!(i64::MIN)),
            ("maximum",json!(i64::MIN),json!(i64::MIN+1)),
        ];
        for (field,bound,value) in pairs {
            let invalid=numeric_form_case(field,bound.clone(),value);
            assert_eq!(typed_reply(&invalid),Err(CodecError::WrongAnswer),"{field}={bound} rounded distinct integers into authority");
            let boundary=numeric_form_case(field,bound.clone(),bound.clone());
            assert_eq!(typed_reply(&boundary).unwrap()["response"]["response"]["content"]["count"],bound);
        }
    }

    #[test]
    fn ac274_numeric_form_bounds_reject_unsafe_float_conversion() {
        use native_requests::*;
        for field in ["minimum","maximum"] {
            for bound in [json!(9007199254740992.0f64),json!(-9007199254740992.0f64)] {
                let case=numeric_form_case(field,bound.clone(),bound.clone());
                assert_eq!(typed_reply(&case),Err(CodecError::Unqualified),"unsafe float bound {bound} silently accepted");
            }
        }
        for (field,bound,value) in [
            ("minimum",json!(9007199254740993u64),json!(9007199254740992.0f64)),
            ("maximum",json!(9007199254740992u64),json!(9007199254740994.0f64)),
            ("minimum",json!(-9007199254740992i64),json!(-9007199254740994.0f64)),
            ("maximum",json!(-9007199254740993i64),json!(-9007199254740992.0f64)),
        ] {
            assert_eq!(typed_reply(&numeric_form_case(field,bound,value)),Err(CodecError::WrongAnswer));
        }
        for (field,bound,value) in [
            ("minimum",json!(1.5),json!(2)),("maximum",json!(1.5),json!(1)),
            ("minimum",json!(1.5),json!(u64::MAX)),("maximum",json!(-1.5),json!(i64::MIN)),
        ] {
            let case=numeric_form_case(field,bound,value.clone());
            assert_eq!(typed_reply(&case).unwrap()["response"]["response"]["content"]["count"],value);
        }
        for (field,value) in [("minimum",json!(1)),("maximum",json!(2))] {
            assert_eq!(typed_reply(&numeric_form_case(field,json!(1.5),value)),Err(CodecError::WrongAnswer));
        }
    }

}

#[cfg(test)]
mod slash_and_context {
    //! G3: the "/" menu's commands and the context meter come only from what the harness reports.
    use super::*;

    fn norms(harness: &str, v: Value) -> Vec<Norm> { parse(harness, "o", &v.to_string()) }

    #[test]
    fn claude_init_reports_its_commands_skills_and_terminal_only_commands() {
        let init = json!({"type": "system", "subtype": "init", "session_id": "s1", "model": "claude-opus-5-5",
            "slash_commands": ["compact", "context", "review", "/release-notes", "deploy", "bad name!", "statusline", "compact"],
            "skills": ["deploy"], "terminal_slash_commands": ["statusline"],
            "agents": ["general-purpose"], "plugins": [{"name": "tools", "path": "/p"}], "mcp_servers": [{"name": "github", "status": "connected"}]});
        let out = norms("claude", init);
        let list = out.iter().find_map(|n| if let Norm::Commands(v) = n { Some(v.clone()) } else { None }).expect("commands");
        assert_eq!(list["harness"], "claude");
        assert_eq!(list["slash_commands"], json!(["compact", "context", "review", "release-notes", "deploy", "statusline"]), "deduplicated, slash dropped, invalid names refused");
        assert_eq!(list["skills"], json!(["deploy"]));
        assert_eq!(list["terminal"], json!(["statusline"]));
        assert_eq!(list["plugins"], json!(["tools"]));
        assert_eq!(list["mcp_servers"], json!(["github"]));
        // An init that reports no commands (older CLI, other fixtures) adds nothing.
        let bare = norms("claude", json!({"type": "system", "subtype": "init", "session_id": "s1", "model": "m"}));
        assert!(!bare.iter().any(|n| matches!(n, Norm::Commands(_))));
    }

    #[test]
    fn claude_usage_and_result_give_the_context_used_and_the_window() {
        let assistant = json!({"type": "assistant", "parent_tool_use_id": null, "message": {"model": "claude-opus-5-5", "content": [{"type": "text", "text": "hi"}],
            "usage": {"input_tokens": 2000, "cache_read_input_tokens": 120000, "cache_creation_input_tokens": 1500, "output_tokens": 500}}});
        let used = norms("claude", assistant).into_iter().find_map(|n| if let Norm::Context(v) = n { Some(v) } else { None }).expect("context");
        assert_eq!(used, json!({"used": 124000, "model": "claude-opus-5-5"}));
        // A sub-agent's call is not the main context.
        let child = json!({"type": "assistant", "parent_tool_use_id": "toolu_1", "message": {"content": [{"type": "text", "text": "x"}], "usage": {"input_tokens": 9}}});
        assert!(!norms("claude", child).iter().any(|n| matches!(n, Norm::Context(_))));
        let result = json!({"type": "result", "subtype": "success", "is_error": false, "result": "ok", "usage": {"input_tokens": 1},
            "modelUsage": {"claude-opus-5-5": {"contextWindow": 200000, "maxOutputTokens": 32000}, "claude-haiku-5-5": {"contextWindow": 0}}});
        let windows = norms("claude", result).into_iter().find_map(|n| if let Norm::Context(v) = n { Some(v) } else { None }).expect("windows");
        assert_eq!(windows, json!({"windows": {"claude-opus-5-5": {"window": 200000, "max_output": 32000}}}), "a zero window is not a window");
        let compact = norms("claude", json!({"type": "system", "subtype": "compact_boundary", "compact_metadata": {"trigger": "manual", "pre_tokens": 150000}}));
        assert!(compact.iter().any(|n| matches!(n, Norm::Context(v) if *v == json!({"compacted": true, "trigger": "manual", "pre_tokens": 150000}))), "no post_tokens reported: none said");
    }

    #[test]
    fn codex_token_usage_gives_the_last_call_against_the_model_window() {
        let update = json!({"method": "thread/tokenUsage/updated", "params": {"threadId": "t", "turnId": "u", "tokenUsage": {
            "total": {"totalTokens": 900000, "inputTokens": 1, "cachedInputTokens": 0, "outputTokens": 1, "reasoningOutputTokens": 0},
            "last": {"totalTokens": 136000, "inputTokens": 130000, "cachedInputTokens": 100000, "outputTokens": 6000, "reasoningOutputTokens": 0},
            "modelContextWindow": 272000}}});
        let out = norms("codex-app", update);
        assert!(out.iter().any(|n| matches!(n, Norm::Usage(_))), "usage is still recorded");
        assert!(out.iter().any(|n| matches!(n, Norm::Context(v) if *v == json!({"used": 136000, "window": 272000}))));
        // No window reported: no meter.
        let bare = json!({"method": "thread/tokenUsage/updated", "params": {"tokenUsage": {"total": {"inputTokens": 1, "outputTokens": 1}}}});
        assert!(!norms("codex-app", bare).iter().any(|n| matches!(n, Norm::Context(_))));
    }

    /// What each pinned harness sends when it compacts (fixtures/harness-compaction: Codex and
    /// OpenCode recorded, Claude Code from source until recorded), read from its typed fields only:
    /// one reading per compaction, with only what it reported.
    #[test]
    fn every_compaction_fixture_is_read_from_its_typed_fields() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/harness-compaction");
        let cases: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("cases.json")).unwrap()).unwrap();
        let readings = |harness: &str, file: &str| -> Vec<Value> {
            let text = std::fs::read_to_string(dir.join(file)).unwrap();
            let lines: Vec<Value> = text.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
            let norms: Vec<Norm> = match harness {
                "claude" => lines.iter().flat_map(|l| parse("claude", "o", &l.to_string())).collect(),
                "codex-app-server" => lines.iter().flat_map(|l| parse("codex-app", "o", &l.to_string())).collect(),
                "opencode-serve" => {
                    let root = lines.iter().find_map(|l| l["properties"]["sessionID"].as_str()).unwrap();
                    let mut turn = crate::opencode_bridge::Turn::new(root, "ollama/fixture");
                    lines.iter().flat_map(|l| turn.lines(l)).flat_map(|b| parse("opencode-serve", "o", &b.to_string())).collect()
                }
                other => panic!("no reader for {other}"),
            };
            // A recording is the whole conversation: its token readings are context too, so only
            // the compaction readings are counted.
            norms.into_iter().filter_map(|n| if let Norm::Context(v) = n { Some(v) } else { None }).filter(|v| v["compacted"] == true).collect()
        };
        let mut seen = 0;
        for (harness, list) in cases.as_object().unwrap() {
            for (case, c) in list.as_object().unwrap() {
                let mut want = c["expect"].clone();
                want["compacted"] = json!(true);
                assert_eq!(readings(harness, c["file"].as_str().unwrap()), vec![want], "{harness} {case}: one reading, only the reported fields");
                seen += 1;
            }
        }
        assert_eq!(seen, 4, "Claude Code auto and manual (from source), Codex and OpenCode (recorded)");
        // OpenCode's own compaction (`auto` true on the recorded part, everything else as recorded)
        // is said as automatic.
        let text = std::fs::read_to_string(dir.join("opencode-serve/manual.jsonl")).unwrap();
        let lines: Vec<Value> = text.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        let auto: Vec<Value> = lines.iter().cloned().map(|mut l| { if l["properties"]["part"]["type"] == "compaction" { l["properties"]["part"]["auto"] = json!(true); } l }).collect();
        let mut turn = crate::opencode_bridge::Turn::new("{{SESSION}}", "ollama/fixture");
        let read: Vec<Value> = auto.iter().flat_map(|l| turn.lines(l)).flat_map(|b| parse("opencode-serve", "o", &b.to_string()))
            .filter_map(|n| if let Norm::Context(v) = n { Some(v) } else { None }).filter(|v| v["compacted"] == true).collect();
        assert_eq!(read, vec![json!({"compacted": true, "trigger": "auto"})]);

        // Codex: only the completed item is the compaction; a sub-agent's thread is its own.
        let started = json!({"method": "item/started", "params": {"item": {"type": "contextCompaction", "id": "c"}, "threadId": "thr-1", "turnId": "turn-1", "startedAtMs": 1}});
        assert!(!norms("codex-app", started).iter().any(|n| matches!(n, Norm::Context(_))));
        let done = json!({"method": "item/completed", "params": {"item": {"type": "contextCompaction", "id": "c"}, "threadId": "thr-child", "turnId": "turn-1", "completedAtMs": 2}});
        assert!(!scope_codex_app_child("thr-child", norms("codex-app", done)).iter().any(|n| matches!(n, Norm::Context(_))), "a sub-agent compacted its own thread");
        // A trigger the harnesses do not type is left out, never shown as said.
        assert_eq!(compaction(Some("reactive"), Some(5), None), json!({"compacted": true, "pre_tokens": 5}));
    }

    #[test]
    fn context_payload_states_the_fraction_and_claude_compaction_points() {
        // 200k window, 32k output reserve capped at 20k: effective 180k, auto-compact 167k, warning 147k.
        assert_eq!(claude_compact_points(200_000, Some(32_000)), Some((167_000, 147_000)));
        assert_eq!(claude_compact_points(200_000, Some(8_000)), Some((179_000, 159_000)));
        assert_eq!(claude_compact_points(10_000, None), None, "a window too small for the reserve has no point");
        let p = context_payload("claude", Some("claude-opus-5-5"), 124_000, 200_000, Some(32_000));
        assert_eq!(p["fraction"], json!(0.62));
        assert_eq!(p["compact_at"], 167_000);
        assert_eq!(p["warn_at"], 147_000);
        let codex = context_payload("codex-app", None, 136_000, 272_000, None);
        assert_eq!(codex["fraction"], json!(0.5));
        assert!(codex.get("compact_at").is_none(), "Codex does not report its compaction point");
        assert_eq!(context_payload("claude", None, 300, 200, None)["fraction"], json!(1.0), "never above the whole window");
    }
}
