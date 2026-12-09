//! The one way the daemon's tools reach a harness, and the guard that a launch carries them.
//!
//! Overseer's chat, a watcher and an agent's channel back to Overseer all get the daemon's tools
//! as one MCP server named `overseer`. `offer` builds that server for a harness, with every tool
//! named and shown to the model; every launch of such a run builds it here (`native_overseer_launch`,
//! `tools_launch`, `channel_launch_args`). `require_shown` then reads the finished launch back, in
//! `start_turn`, for every turn of a run of the daemon's own (first start, resume, a new session
//! after a move or without recorded tools, a check-in): a launch that would leave the model without
//! one of the tools is refused, never run. A harness the tools can't be shown on is not used for
//! Overseer's chat (`shows_tools`, which Continuity also asks before it moves the chat).

use anyhow::Result;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::Path;

/// The harnesses that show a model the daemon's tools: Claude Code (`--mcp-config` with the tools
/// allowed), Codex (`mcp_servers.overseer` with the tools up front, `super::CODEX_TOOLS_UP_FRONT`)
/// and OpenCode, its CLI or its local server (`mcp.overseer` in its config). Gemini and the generic
/// harness take no MCP server.
pub(crate) fn shows_tools(harness: &str) -> bool {
    matches!(harness, "claude" | "codex" | "codex-app" | "opencode" | "opencode-serve")
}

/// The harnesses an agent's channel back to Overseer goes to (an agent elsewhere has none; it is
/// not a run of the daemon's own). An agent Continuity moves to a local model on OpenCode's local
/// server keeps its channel there, as on OpenCode's command line. Antigravity takes it as an ACP
/// `mcpServers` entry of each session (agy 1.5.21 runs such a server's tools, recorded in
/// `fixtures/transcripts/antigravity-acp/session-2.jsonl`).
pub(crate) fn takes_channel(harness: &str) -> bool {
    matches!(harness, "claude" | "codex-app" | "opencode" | "opencode-serve" | "antigravity")
}

/// The name agy gives a tool of an ACP MCP server: `mcp_<server>_<tool>` (recorded: `mcp_probe_ping`).
pub(crate) fn agy_tool_name(tool: &str) -> String {
    format!("mcp_overseer_{tool}")
}

/// Claude Code's built-in tools that Overseer's chat (and a read-only watcher) never has: no shell,
/// no file writing, no network, no subagents, no to-do list, no questions and no plan mode
/// (AC-184, AC-200). It reads through the daemon's tools.
pub(crate) const CLAUDE_BUILTINS_OFF: &str = "Bash,Edit,Write,MultiEdit,NotebookEdit,WebFetch,WebSearch,Agent,Task,TodoWrite,KillShell,BashOutput,ToolSearch,AskUserQuestion,EnterPlanMode,ExitPlanMode";

/// The same built-ins as OpenCode names them (1.15.13, `opencode debug agent build`), turned off
/// in its config's `tools` (OpenCode then denies and hides each one). Plan mode's own tools are
/// off too: Overseer's chat is never told it is in plan mode.
pub(crate) const OPENCODE_BUILTINS_OFF: &[&str] = &["bash", "edit", "write", "patch", "multiedit", "webfetch", "websearch", "codesearch", "task", "todowrite", "todoread", "question", "plan_enter", "plan_exit"];

/// OpenCode's `tools` entry that turns `OPENCODE_BUILTINS_OFF` off.
pub(crate) fn opencode_builtins_off() -> Value {
    Value::Object(OPENCODE_BUILTINS_OFF.iter().map(|t| (t.to_string(), json!(false))).collect())
}

/// Claude Code's arguments for a turn of Overseer's chat. Restricted: its built-ins off. Full
/// (chat_tools.rs): they stay on, and each project folder is one it may work in (`--add-dir`).
pub(crate) fn claude_chat_args(config: &Path, allowed: String, full: bool, folders: &[String]) -> Vec<String> {
    // Partial messages: Overseer's reply streams into its chat as it is written.
    let mut args: Vec<String> = vec!["--include-partial-messages".into(), "--mcp-config".into(), config.display().to_string(), "--strict-mcp-config".into(), "--allowedTools".into(), allowed];
    if !full {
        args.extend(["--disallowedTools".into(), CLAUDE_BUILTINS_OFF.into()]);
        return args;
    }
    for folder in folders {
        args.extend(["--add-dir".into(), folder.clone()]);
    }
    args
}

/// OpenCode's config for a turn of Overseer's chat. Restricted: its built-ins off. Full: they
/// stay on, and each project folder is allowed as a folder outside its own (`external_directory`).
pub(crate) fn opencode_chat_config(server: Value, full: bool, folders: &[String]) -> Value {
    let mut body = json!({"$schema": "https://opencode.ai/config.json", "mcp": {"overseer": server}});
    if !full {
        body["tools"] = opencode_builtins_off();
        return body;
    }
    let outside: serde_json::Map<String, Value> = folders.iter().map(|folder| (format!("{folder}/**"), json!("allow"))).collect();
    body["permission"] = json!({"external_directory": outside});
    body
}

/// What Overseer's chat says while Continuity keeps it from a harness that can't show it its
/// tools: the owner's words wait there, never answered without the tools.
pub(crate) const WAITING_PREFIX: &str = "Waiting for a connection: Overseer's tools aren't available on ";

pub(crate) fn waiting_words(account: &str) -> String {
    format!("{WAITING_PREFIX}{account}")
}

/// A launch, or a harness, that would leave Overseer's model without its tools: the error every
/// refusal here carries, so Continuity can tell it from any other failure to move (it then keeps
/// the chat waiting with `waiting_words`, never answered without tools).
#[derive(Debug)]
pub(crate) struct ToolsNotShown(pub String);

impl std::fmt::Display for ToolsNotShown {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str(&self.0) }
}

impl std::error::Error for ToolsNotShown {}

/// Whether an error is (or was caused by) a refusal of Overseer's tools.
pub(crate) fn is_tools_not_shown(e: &anyhow::Error) -> bool {
    e.chain().any(|c| c.downcast_ref::<ToolsNotShown>().is_some())
}

fn refused(words: String) -> anyhow::Error {
    anyhow::Error::new(ToolsNotShown(words))
}

/// Why Overseer's tools can't be on a harness, in the owner's words.
pub(crate) fn not_shown_words(harness: &str) -> String {
    format!("Overseer can't run on {}: its tools can't be shown to the model there", crate::handoff::harness_name(harness))
}

/// The daemon's MCP server as a harness starts it: `overseerd mcp` with its arguments and the
/// environment that carries a token (empty when the launch's capability file carries it).
pub(crate) struct Server {
    pub command: String,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
}

/// The `overseer` server for one harness, with every tool in `tools` offered and shown.
pub(crate) enum Offer {
    /// Claude Code: the `--mcp-config` file's body and the `--allowedTools` list.
    Claude { config: Value, allowed: String },
    /// Codex: its `-c` overrides (a thread's `config` on the app server).
    Codex { args: Vec<String> },
    /// OpenCode: the `mcp.overseer` entry of its config.
    OpenCode { server: Value },
}

pub(crate) fn offer(harness: &str, server: &Server, tools: &[String]) -> Result<Offer> {
    Ok(match harness {
        "claude" => {
            let mut entry = json!({"type": "stdio", "command": server.command, "args": server.args});
            if !server.env.is_empty() { entry["env"] = json!(server.env); }
            Offer::Claude {
                config: json!({"mcpServers": {"overseer": entry}}),
                allowed: tools.iter().map(|t| format!("mcp__overseer__{t}")).collect::<Vec<_>>().join(","),
            }
        }
        "codex" | "codex-app" => {
            let mut args = vec!["-c".to_string(), format!("mcp_servers.overseer.command={}", json!(server.command)),
                "-c".into(), format!("mcp_servers.overseer.args={}", json!(server.args))];
            if !server.env.is_empty() {
                let pairs = server.env.iter().map(|(k, v)| format!("{k} = {}", json!(v))).collect::<Vec<_>>().join(", ");
                args.extend(["-c".into(), format!("mcp_servers.overseer.env={{ {pairs} }}")]);
            }
            args.extend(["-c".into(), super::CODEX_TOOLS_UP_FRONT.into()]);
            for t in tools {
                args.extend(["-c".into(), format!("mcp_servers.overseer.tools.{t}.approval_mode=\"approve\"")]);
            }
            Offer::Codex { args }
        }
        "opencode" | "opencode-serve" => {
            let mut command = vec![server.command.clone()];
            command.extend(server.args.iter().cloned());
            let mut entry = json!({"type": "local", "command": command, "enabled": true});
            if !server.env.is_empty() { entry["environment"] = json!(server.env); }
            Offer::OpenCode { server: entry }
        }
        _ => return Err(refused(not_shown_words(harness))),
    })
}

/// An agent's channel on Antigravity (never Overseer's own chat, which `shows_tools` keeps off
/// agy): the ACP `mcpServers` entry each of its sessions gets (`env` as `[{name, value}]`), and
/// agy's names of the channel's tools, which the bridge allows without asking.
pub(crate) fn acp_channel(server: &Server, tools: &[String]) -> (Value, Vec<String>) {
    let env: Vec<Value> = server.env.iter().map(|(k, v)| json!({"name": k, "value": v})).collect();
    let entry = json!({"name": "overseer", "command": server.command, "args": server.args, "env": env});
    (entry, tools.iter().map(|t| agy_tool_name(t)).collect())
}

/// Refuses a finished launch that would not show its model every tool in `tools` from the
/// `overseer` server: the server must be there, start the daemon's `mcp`, and offer and show each
/// tool the way `offer` does for the harness.
pub(crate) fn require_shown(harness: &str, launch: &crate::adapters::Launch, cwd: &Path, tools: &[String]) -> Result<()> {
    let missing = missing_tools(harness, launch, cwd, tools)?;
    if !missing.is_empty() {
        return Err(refused(format!("Overseer's tools were not all given to {}, so it was not started (missing: {})", crate::handoff::harness_name(harness), missing.join(", "))));
    }
    Ok(())
}

/// The guard for a turn of Overseer's chat: `require_shown`, and the launch has the same
/// built-ins off as Claude Code's (AC-184) and is never a plan or read-only agent that tells the
/// model it is in plan mode (the local model said "we're in plan mode").
pub(crate) fn require_chat_launch(harness: &str, launch: &crate::adapters::Launch, cwd: &Path, tools: &[String]) -> Result<()> {
    require_shown(harness, launch, cwd, tools)?;
    let refuse = |why: String| -> Result<()> {
        Err(refused(format!("Overseer's chat was not started on {}: {why}", crate::handoff::harness_name(harness))))
    };
    match harness {
        "claude" => {
            let flag = |name: &str| launch.args.iter().position(|a| a == name).and_then(|i| launch.args.get(i + 1)).cloned();
            if flag("--permission-mode").as_deref() == Some("plan") {
                return refuse("it would run in plan mode".into());
            }
            let denied: Vec<String> = flag("--disallowedTools").unwrap_or_default().split(',').map(str::to_string).collect();
            let open: Vec<&str> = CLAUDE_BUILTINS_OFF.split(',').filter(|t| !denied.iter().any(|d| d == t)).collect();
            if !open.is_empty() {
                return refuse(format!("its own {} would be on", open.join(", ")));
            }
        }
        "opencode" | "opencode-serve" => {
            let config = opencode_config(launch, cwd);
            let open: Vec<&str> = OPENCODE_BUILTINS_OFF.iter().copied().filter(|t| config["tools"][*t] != false).collect();
            if !open.is_empty() {
                return refuse(format!("its own {} would be on", open.join(", ")));
            }
            if let Some(mode) = serve_plan_mode(harness, launch) {
                return refuse(format!("it would run in OpenCode's {mode} agent, which tells the model it is in plan mode"));
            }
        }
        _ => {}
    }
    Ok(())
}

/// The mode of an OpenCode server launch when it picks OpenCode's plan agent. The bridge's start
/// line names the mode.
fn serve_plan_mode(harness: &str, launch: &crate::adapters::Launch) -> Option<String> {
    if harness != "opencode-serve" {
        return None;
    }
    let start: Value = launch.initial_stdin.as_deref().and_then(|l| serde_json::from_str(l.trim()).ok()).unwrap_or(Value::Null);
    let mode = start["mode"].as_str().unwrap_or(crate::opencode_bridge::DEFAULT_MODE);
    let agent = crate::opencode_bridge::rules(mode).map(|(agent, _)| agent).unwrap_or("plan");
    (agent == "plan").then(|| mode.to_string())
}

/// The guard for a turn of Overseer's chat in full (chat_tools.rs): `require_shown`, its tool's
/// own abilities are on, and it is never a plan agent or mode.
pub(crate) fn require_full_chat_launch(harness: &str, launch: &crate::adapters::Launch, cwd: &Path, tools: &[String]) -> Result<()> {
    require_shown(harness, launch, cwd, tools)?;
    let refuse = |why: String| -> Result<()> {
        Err(refused(format!("Overseer's chat was not started on {}: {why}", crate::handoff::harness_name(harness))))
    };
    match harness {
        "claude" => {
            let flag = |name: &str| launch.args.iter().position(|a| a == name).and_then(|i| launch.args.get(i + 1)).cloned();
            if flag("--permission-mode").as_deref() == Some("plan") {
                return refuse("it would run in plan mode".into());
            }
            let denied: Vec<String> = flag("--disallowedTools").unwrap_or_default().split(',').map(str::to_string).collect();
            let off: Vec<&str> = CLAUDE_BUILTINS_OFF.split(',').filter(|t| denied.iter().any(|d| d == t)).collect();
            if !off.is_empty() {
                return refuse(format!("its own {} would be off", off.join(", ")));
            }
        }
        "opencode" | "opencode-serve" => {
            let config = opencode_config(launch, cwd);
            let off: Vec<&str> = OPENCODE_BUILTINS_OFF.iter().copied().filter(|t| config["tools"][*t] == false).collect();
            if !off.is_empty() {
                return refuse(format!("its own {} would be off", off.join(", ")));
            }
            if let Some(mode) = serve_plan_mode(harness, launch) {
                return refuse(format!("it would run in OpenCode's {mode} agent, which tells the model it is in plan mode"));
            }
        }
        _ => {}
    }
    Ok(())
}

/// OpenCode's config as a launch gives it: the inline config that carries the `overseer` server,
/// else the folder's `opencode.json`.
fn opencode_config(launch: &crate::adapters::Launch, cwd: &Path) -> Value {
    launch.env.get("OPENCODE_CONFIG_CONTENT").and_then(|c| serde_json::from_str::<Value>(c).ok())
        .filter(|c| c["mcp"]["overseer"].is_object())
        .or_else(|| std::fs::read(cwd.join("opencode.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()))
        .unwrap_or(Value::Null)
}

fn missing_tools(harness: &str, launch: &crate::adapters::Launch, cwd: &Path, tools: &[String]) -> Result<Vec<String>> {
    let all = || tools.to_vec();
    let starts_mcp = |command: Option<&Value>, args: Option<&Value>| {
        command.and_then(Value::as_str).is_some_and(|c| !c.is_empty())
            && args.and_then(Value::as_array).and_then(|a| a.first()).and_then(Value::as_str) == Some("mcp")
    };
    Ok(match harness {
        "claude" => {
            let flag = |name: &str| launch.args.iter().position(|a| a == name).and_then(|i| launch.args.get(i + 1)).cloned();
            let config = launch.args.iter().enumerate().filter(|(_, a)| *a == "--mcp-config")
                .filter_map(|(i, _)| launch.args.get(i + 1))
                .filter_map(|p| std::fs::read(p).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()))
                .find(|c| c["mcpServers"]["overseer"].is_object());
            let Some(config) = config else { return Ok(all()) };
            let server = &config["mcpServers"]["overseer"];
            if !starts_mcp(server.get("command"), server.get("args")) { return Ok(all()); }
            let allowed: Vec<String> = flag("--allowedTools").unwrap_or_default().split(',').map(str::to_string).collect();
            let denied: Vec<String> = flag("--disallowedTools").unwrap_or_default().split(',').map(str::to_string).collect();
            tools.iter().filter(|t| { let n = format!("mcp__overseer__{t}"); !allowed.contains(&n) || denied.contains(&n) }).cloned().collect()
        }
        "codex" | "codex-app" => {
            // The app server takes them as the thread's config; Codex exec as `-c` arguments.
            let mut config = launch.thread_config.as_object().cloned().unwrap_or_default();
            config.extend(crate::adapters::codex_thread_overrides(&launch.args)?.0);
            let shown = config.get("mcp_servers.overseer.omit_tools_from").and_then(Value::as_array).is_some_and(|o| o.iter().any(|v| v == "deferred"));
            let off = config.get("mcp_servers.overseer.enabled") == Some(&json!(false));
            if !shown || off || !starts_mcp(config.get("mcp_servers.overseer.command"), config.get("mcp_servers.overseer.args")) { return Ok(all()); }
            let disabled = config.get("mcp_servers.overseer.disabled_tools").and_then(Value::as_array).cloned().unwrap_or_default();
            tools.iter().filter(|t| config.get(&format!("mcp_servers.overseer.tools.{t}.approval_mode")).is_none() || disabled.iter().any(|d| d == t.as_str())).cloned().collect()
        }
        "opencode" | "opencode-serve" => {
            let config = opencode_config(launch, cwd);
            let server = &config["mcp"]["overseer"];
            let command = server["command"].as_array();
            let runs_mcp = command.is_some_and(|c| c.len() > 1 && c[0].as_str().is_some_and(|s| !s.is_empty()) && c[1] == "mcp");
            if !runs_mcp || server["enabled"] != true { return Ok(all()); }
            // OpenCode names an MCP tool `<server>_<tool>`; a `false` there (or for the whole
            // server, `overseer*`) hides it.
            let hidden = |t: &str| config["tools"].as_object().is_some_and(|m| m.iter().any(|(k, v)| v == false && (k == &format!("overseer_{t}") || k == "overseer*" || k == "overseer_*")));
            tools.iter().filter(|t| hidden(t)).cloned().collect()
        }
        "antigravity" => {
            // The bridge's channel file (`acp_channel`): the `overseer` server and the tools it allows.
            let file = launch.env.get(crate::gemini_bridge::ACP_MCP_ENV)
                .and_then(|p| std::fs::read(p).ok()).and_then(|b| serde_json::from_slice::<Value>(&b).ok()).unwrap_or(Value::Null);
            let server = file["mcpServers"].as_array().into_iter().flatten().find(|s| s["name"] == "overseer");
            if !server.is_some_and(|s| starts_mcp(s.get("command"), s.get("args"))) { return Ok(all()); }
            let allowed: Vec<&str> = file["allowed"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
            tools.iter().filter(|t| !allowed.contains(&agy_tool_name(t).as_str())).cloned().collect()
        }
        _ => return Err(refused(not_shown_words(harness))),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(role: &str) -> Vec<String> {
        super::super::tool_list(role).iter().map(|t| t["name"].as_str().unwrap().to_string()).collect()
    }

    /// The launches `offer` builds for each harness, as each launch path assembles them.
    fn launch_for(harness: &str, offer: Offer, dir: &Path) -> crate::adapters::Launch {
        let mut launch = crate::adapters::Launch { program: "x".into(), args: Vec::new(), env: BTreeMap::new(), initial_stdin: None, close_stdin: true, thread_config: Value::Null };
        match offer {
            Offer::Claude { config, allowed } => {
                let path = dir.join(format!("{harness}-mcp.json"));
                std::fs::write(&path, config.to_string()).unwrap();
                launch.args = vec!["--mcp-config".into(), path.display().to_string(), "--allowedTools".into(), allowed];
            }
            Offer::Codex { args } if harness == "codex-app" => launch.thread_config = Value::Object(crate::adapters::codex_thread_overrides(&args).unwrap().0),
            Offer::Codex { args } => launch.args = args,
            Offer::OpenCode { server } => { launch.env.insert("OPENCODE_CONFIG_CONTENT".into(), json!({"mcp": {"overseer": server}}).to_string()); }
        }
        launch
    }

    /// Every role of the daemon's own (Overseer's chat, a watcher, an agent's channel) on every
    /// harness: the offer shows every tool, and the guard finds each one; any harness that can't
    /// show them is refused in plain words.
    #[test]
    fn every_role_on_every_harness_is_offered_and_shown_all_its_tools_or_refused() {
        let dir = tempfile::tempdir().unwrap();
        let channel: Vec<String> = super::super::channel::CHANNEL_TOOLS.iter().map(|s| s.to_string()).collect();
        let roles = [("overseer", names("overseer")), ("watcher", names("watcher")), ("channel", channel)];
        let server = Server { command: "/bin/overseerd".into(), args: vec!["mcp".into(), "--socket".into(), "/tmp/s".into()], env: BTreeMap::new() };
        for harness in ["claude", "codex", "codex-app", "opencode", "opencode-serve", "gemini", "antigravity", "generic"] {
            for (role, tools) in &roles {
                assert!(!tools.is_empty());
                match offer(harness, &server, tools) {
                    Ok(o) => {
                        assert!(shows_tools(harness), "{harness} {role}");
                        let launch = launch_for(harness, o, dir.path());
                        require_shown(harness, &launch, dir.path(), tools).unwrap_or_else(|e| panic!("{harness} {role}: {e}"));
                        // The guard notices any one tool left out.
                        let fewer = &tools[1..];
                        let short = launch_for(harness, offer(harness, &server, fewer).unwrap(), dir.path());
                        if !harness.starts_with("opencode") {
                            assert!(require_shown(harness, &short, dir.path(), tools).is_err(), "{harness} {role}: a missing tool is refused");
                        }
                    }
                    Err(e) => {
                        assert!(!shows_tools(harness), "{harness} {role}");
                        assert_eq!(e.to_string(), not_shown_words(harness));
                    }
                }
            }
        }
    }

    /// Overseer's chat is offered and shown find_repos and add_repo on every harness that can show
    /// tools (Overseer said it could not search for a repository), and a launch
    /// that leaves either out is refused.
    #[test]
    fn overseer_chat_is_shown_find_repos_and_add_repo_on_every_harness() {
        let dir = tempfile::tempdir().unwrap();
        let tools = names("overseer");
        let server = Server { command: "/bin/overseerd".into(), args: vec!["mcp".into()], env: BTreeMap::new() };
        for name in ["find_repos", "add_repo"] {
            assert!(tools.iter().any(|t| t == name), "{name} is one of Overseer chat's tools");
            assert!(!names("watcher").iter().any(|t| t == name) && !names("agent").iter().any(|t| t == name), "{name} is Overseer chat's only");
            let without: Vec<String> = tools.iter().filter(|t| *t != name).cloned().collect();
            for harness in ["claude", "codex", "codex-app", "opencode", "opencode-serve"] {
                let launch = launch_for(harness, offer(harness, &server, &tools).unwrap(), dir.path());
                require_shown(harness, &launch, dir.path(), &tools).unwrap_or_else(|e| panic!("{harness}: {e}"));
                if harness == "claude" {
                    let Offer::Claude { allowed, .. } = offer(harness, &server, &tools).unwrap() else { unreachable!() };
                    assert!(allowed.split(',').any(|a| a == format!("mcp__overseer__{name}")), "{allowed}");
                }
                if !harness.starts_with("opencode") {
                    let short = launch_for(harness, offer(harness, &server, &without).unwrap(), dir.path());
                    let refused = require_shown(harness, &short, dir.path(), &tools).unwrap_err().to_string();
                    assert!(refused.contains(name), "{harness}: {refused}");
                }
            }
        }
    }

    /// The ways a launch can carry the server but leave the model without it are refused.
    #[test]
    fn a_launch_that_hides_the_tools_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let tools = names("overseer");
        let server = Server { command: "/bin/overseerd".into(), args: vec!["mcp".into()], env: BTreeMap::new() };
        // Codex without `omit_tools_from`: the tools are deferred (the production chat).
        let Offer::Codex { args } = offer("codex-app", &server, &tools).unwrap() else { unreachable!() };
        let mut config = crate::adapters::codex_thread_overrides(&args).unwrap().0;
        config.remove("mcp_servers.overseer.omit_tools_from");
        let mut launch = launch_for("codex-app", Offer::Codex { args: Vec::new() }, dir.path());
        launch.thread_config = Value::Object(config);
        assert!(require_shown("codex-app", &launch, dir.path(), &tools).is_err());
        // No server at all.
        assert!(require_shown("codex-app", &launch_for("codex-app", Offer::Codex { args: Vec::new() }, dir.path()), dir.path(), &tools).is_err());
        // Claude with a tool disallowed.
        let mut claude = launch_for("claude", offer("claude", &server, &tools).unwrap(), dir.path());
        claude.args.extend(["--disallowedTools".into(), "mcp__overseer__sessions".into()]);
        assert!(require_shown("claude", &claude, dir.path(), &tools).unwrap_err().to_string().contains("sessions"));
        // OpenCode with the server's tools turned off.
        let Offer::OpenCode { server: entry } = offer("opencode", &server, &tools).unwrap() else { unreachable!() };
        let mut open = launch_for("opencode", Offer::OpenCode { server: entry.clone() }, dir.path());
        open.env.insert("OPENCODE_CONFIG_CONTENT".into(), json!({"mcp": {"overseer": entry}, "tools": {"overseer_*": false}}).to_string());
        assert!(require_shown("opencode", &open, dir.path(), &tools).is_err());
    }

    /// The launch Overseer's chat gets on OpenCode's local server, as `native_overseer_launch`
    /// builds it: the `overseer` server with every tool shown, the same built-ins off as Claude
    /// Code's, and the bridge's start line in a build-agent mode. Plan mode, a built-in left on or
    /// a hidden tool is refused, typed, so Continuity can tell it from other failures.
    fn chat_on_local_server(mode: &str, tools_entry: Value, tools: &[String]) -> crate::adapters::Launch {
        let server = Server { command: "/bin/overseerd".into(), args: vec!["mcp".into(), "--socket".into(), "/tmp/s".into(), "--capability-file".into(), "/tmp/c".into()], env: BTreeMap::new() };
        let Offer::OpenCode { server } = offer("opencode-serve", &server, tools).unwrap() else { unreachable!() };
        let mut launch = crate::adapters::Launch { program: "overseerd".into(), args: vec!["opencode-bridge".into(), "--opencode".into(), "/bin/opencode".into()],
            env: BTreeMap::new(), initial_stdin: Some(crate::opencode_bridge::start_line("hi", "qwen3-coder:30b-64k", mode, None, "Talk to Overseer")), close_stdin: false, thread_config: Value::Null };
        launch.env.insert("OPENCODE_CONFIG_CONTENT".into(), json!({"$schema": "https://opencode.ai/config.json", "mcp": {"overseer": server}, "tools": tools_entry}).to_string());
        launch
    }

    #[test]
    fn overseer_chat_on_opencodes_local_server_has_its_tools_and_never_plan_mode() {
        let dir = tempfile::tempdir().unwrap();
        let tools = names("overseer");
        assert!(shows_tools("opencode-serve"));
        for mode in ["manual", "acceptEdits", "auto"] {
            let launch = chat_on_local_server(mode, opencode_builtins_off(), &tools);
            require_chat_launch("opencode-serve", &launch, dir.path(), &tools).unwrap_or_else(|e| panic!("{mode}: {e}"));
            let config: Value = serde_json::from_str(&launch.env["OPENCODE_CONFIG_CONTENT"]).unwrap();
            assert_eq!(config["mcp"]["overseer"]["command"][1], "mcp");
        }
        // OpenCode's plan agent: refused before anything starts.
        let plan = require_chat_launch("opencode-serve", &chat_on_local_server("plan", opencode_builtins_off(), &tools), dir.path(), &tools).unwrap_err();
        assert!(is_tools_not_shown(&plan) && plan.to_string().contains("plan"), "{plan}");
        // A built-in left on (the shell): refused.
        let mut shell = opencode_builtins_off();
        shell.as_object_mut().unwrap().remove("bash");
        let on = require_chat_launch("opencode-serve", &chat_on_local_server("manual", shell, &tools), dir.path(), &tools).unwrap_err();
        assert!(is_tools_not_shown(&on) && on.to_string().contains("bash"), "{on}");
        // The server's tools hidden by the config: refused, typed.
        let mut hidden = opencode_builtins_off();
        hidden["overseer_*"] = json!(false);
        let hid = require_chat_launch("opencode-serve", &chat_on_local_server("manual", hidden, &tools), dir.path(), &tools).unwrap_err();
        assert!(is_tools_not_shown(&hid) && hid.to_string().contains("missing"), "{hid}");
        // No server at all.
        let mut bare = chat_on_local_server("manual", opencode_builtins_off(), &tools);
        bare.env.clear();
        assert!(is_tools_not_shown(&require_chat_launch("opencode-serve", &bare, dir.path(), &tools).unwrap_err()));
        // Any other failure is not a refusal of the tools.
        assert!(!is_tools_not_shown(&anyhow::anyhow!("the connection failed")));
    }

    /// Claude Code's chat launch is held to the same rule: its built-ins off, never plan mode.
    #[test]
    fn overseer_chat_on_claude_is_refused_in_plan_mode_or_with_a_builtin_on() {
        let dir = tempfile::tempdir().unwrap();
        let tools = names("overseer");
        let server = Server { command: "/bin/overseerd".into(), args: vec!["mcp".into()], env: BTreeMap::new() };
        let mut launch = launch_for("claude", offer("claude", &server, &tools).unwrap(), dir.path());
        assert!(require_chat_launch("claude", &launch, dir.path(), &tools).unwrap_err().to_string().contains("Bash"));
        launch.args.extend(["--disallowedTools".into(), CLAUDE_BUILTINS_OFF.into()]);
        require_chat_launch("claude", &launch, dir.path(), &tools).unwrap();
        launch.args.extend(["--permission-mode".into(), "plan".into()]);
        assert!(is_tools_not_shown(&require_chat_launch("claude", &launch, dir.path(), &tools).unwrap_err()));
    }

    /// The chat's launch per mode on Claude Code: restricted has every built-in off and no folder
    /// but its own; full has none off and each project folder added, and each guard takes its own.
    #[test]
    fn claude_chat_args_turn_the_builtins_off_only_when_restricted_and_add_the_folders_only_when_full() {
        let dir = tempfile::tempdir().unwrap();
        let tools = names("overseer");
        let server = Server { command: "/bin/overseerd".into(), args: vec!["mcp".into()], env: BTreeMap::new() };
        let folders = vec!["/work/shop-api".to_string(), "/work/web".to_string()];
        let launch_in = |full: bool| {
            let mut launch = launch_for("claude", offer("claude", &server, &tools).unwrap(), dir.path());
            let (config, allowed) = (std::path::PathBuf::from(&launch.args[1]), launch.args[3].clone());
            launch.args = claude_chat_args(&config, allowed, full, &folders);
            launch
        };
        let flag = |args: &[String], name: &str| args.iter().position(|a| a == name).map(|i| args[i + 1].clone());
        let added = |args: &[String]| args.windows(2).filter(|w| w[0] == "--add-dir").map(|w| w[1].clone()).collect::<Vec<_>>();

        let restricted = launch_in(false);
        assert_eq!(flag(&restricted.args, "--disallowedTools").as_deref(), Some(CLAUDE_BUILTINS_OFF));
        assert!(added(&restricted.args).is_empty(), "{:?}", restricted.args);
        require_chat_launch("claude", &restricted, dir.path(), &tools).unwrap();
        assert!(require_full_chat_launch("claude", &restricted, dir.path(), &tools).unwrap_err().to_string().contains("its own Bash"));

        let mut full = launch_in(true);
        assert_eq!(flag(&full.args, "--disallowedTools"), None, "{:?}", full.args);
        assert_eq!(added(&full.args), folders);
        assert!(flag(&full.args, "--allowedTools").unwrap().contains("mcp__overseer__propose"), "Overseer's tools as before");
        require_full_chat_launch("claude", &full, dir.path(), &tools).unwrap();
        assert!(require_chat_launch("claude", &full, dir.path(), &tools).is_err(), "the restricted guard refuses it");
        full.args.extend(["--permission-mode".into(), "plan".into()]);
        assert!(is_tools_not_shown(&require_full_chat_launch("claude", &full, dir.path(), &tools).unwrap_err()), "never plan mode");
    }

    /// The same on OpenCode: its `tools` entry off only when restricted, the folders allowed as
    /// folders outside its own only when full.
    #[test]
    fn opencode_chat_config_turns_the_builtins_off_only_when_restricted_and_allows_the_folders_only_when_full() {
        let dir = tempfile::tempdir().unwrap();
        let tools = names("overseer");
        let server = Server { command: "/bin/overseerd".into(), args: vec!["mcp".into()], env: BTreeMap::new() };
        let Offer::OpenCode { server: entry } = offer("opencode", &server, &tools).unwrap() else { panic!("an OpenCode offer") };
        let launch_with = |config: &Value| {
            let mut launch = launch_for("opencode", offer("opencode", &server, &tools).unwrap(), dir.path());
            launch.env.insert("OPENCODE_CONFIG_CONTENT".into(), config.to_string());
            launch
        };

        let restricted = opencode_chat_config(entry.clone(), false, &["/work/shop-api".to_string()]);
        assert_eq!(restricted["tools"], opencode_builtins_off());
        assert!(restricted["permission"].is_null(), "{restricted}");
        require_chat_launch("opencode", &launch_with(&restricted), dir.path(), &tools).unwrap();
        assert!(require_full_chat_launch("opencode", &launch_with(&restricted), dir.path(), &tools).is_err());

        let full = opencode_chat_config(entry, true, &["/work/shop-api".to_string()]);
        assert!(full["tools"].is_null(), "{full}");
        assert_eq!(full["permission"]["external_directory"], json!({"/work/shop-api/**": "allow"}));
        require_full_chat_launch("opencode", &launch_with(&full), dir.path(), &tools).unwrap();
        assert!(require_chat_launch("opencode", &launch_with(&full), dir.path(), &tools).is_err());
    }

    /// Every built-in tool OpenCode 1.15.13 used in the recorded local-server sessions
    /// (fixtures/transcripts) that writes, runs, delegates or keeps a to-do list is one Overseer's
    /// chat has off; each of Claude Code's has its OpenCode twin off, or OpenCode has none.
    #[test]
    fn the_builtins_off_cover_the_recorded_opencode_tools_and_claudes_list() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("fixtures/transcripts");
        let mut used = std::collections::BTreeSet::new();
        for entry in std::fs::read_dir(&dir).unwrap().flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.starts_with("opencode-1.15.13-serve-") { continue; }
            for line in std::fs::read_to_string(entry.path()).unwrap().lines() {
                let v: Value = serde_json::from_str(line).unwrap();
                if let Some(tool) = v["properties"]["part"]["tool"].as_str() { used.insert(tool.to_string()); }
            }
        }
        assert!(used.contains("bash") && used.contains("write") && used.contains("task") && used.contains("todowrite"), "{used:?}");
        for tool in &used {
            assert!(OPENCODE_BUILTINS_OFF.contains(&tool.as_str()), "{tool} is on in Overseer's chat");
        }
        let twin = |claude: &str| match claude {
            "Bash" | "KillShell" | "BashOutput" => Some("bash"),
            "Edit" | "NotebookEdit" => Some("edit"),
            "Write" => Some("write"),
            "MultiEdit" => Some("multiedit"),
            "WebFetch" => Some("webfetch"),
            "WebSearch" => Some("websearch"),
            "Agent" | "Task" => Some("task"),
            "TodoWrite" => Some("todowrite"),
            "AskUserQuestion" => Some("question"),
            "EnterPlanMode" => Some("plan_enter"),
            "ExitPlanMode" => Some("plan_exit"),
            "ToolSearch" => None,
            other => panic!("{other} has no OpenCode twin named"),
        };
        for claude in CLAUDE_BUILTINS_OFF.split(',') {
            if let Some(t) = twin(claude) { assert!(OPENCODE_BUILTINS_OFF.contains(&t), "{claude} → {t}"); }
        }
    }

    /// An agent's channel on Antigravity is one ACP stdio server, `overseer`, with the token as an
    /// ACP `env` pair, and every channel tool by agy's name (AC-372).
    #[test]
    fn an_antigravity_channel_is_one_acp_server_with_every_channel_tool() {
        let channel: Vec<String> = super::super::channel::CHANNEL_TOOLS.iter().map(|s| s.to_string()).collect();
        let server = Server { command: "/bin/overseerd".into(), args: vec!["mcp".into(), "--socket".into(), "/tmp/s".into()],
            env: [("OVERSEER_MCP_TOKEN".to_string(), "t".to_string())].into() };
        let (entry, allowed) = acp_channel(&server, &channel);
        assert_eq!(entry, json!({"name": "overseer", "command": "/bin/overseerd", "args": ["mcp", "--socket", "/tmp/s"],
            "env": [{"name": "OVERSEER_MCP_TOKEN", "value": "t"}]}));
        assert_eq!(allowed, channel.iter().map(|t| format!("mcp_overseer_{t}")).collect::<Vec<_>>());
        assert!(takes_channel("antigravity") && !shows_tools("antigravity"), "an agent's channel, never Overseer's own chat");
        // The guard reads the bridge's channel file back: every tool there passes, one left out is refused.
        let dir = tempfile::tempdir().unwrap();
        let launch_with = |allowed: &[String]| {
            let file = dir.path().join(format!("acp-{}.json", allowed.len()));
            std::fs::write(&file, json!({"mcpServers": [entry], "allowed": allowed}).to_string()).unwrap();
            let mut launch = crate::adapters::Launch { program: "x".into(), args: Vec::new(), env: BTreeMap::new(), initial_stdin: None, close_stdin: true, thread_config: Value::Null };
            launch.env.insert(crate::gemini_bridge::ACP_MCP_ENV.into(), file.display().to_string());
            launch
        };
        require_shown("antigravity", &launch_with(&allowed), dir.path(), &channel).unwrap();
        assert!(require_shown("antigravity", &launch_with(&allowed[1..]), dir.path(), &channel).is_err());
        let bare = crate::adapters::Launch { program: "x".into(), args: Vec::new(), env: BTreeMap::new(), initial_stdin: None, close_stdin: true, thread_config: Value::Null };
        assert!(require_shown("antigravity", &bare, dir.path(), &channel).is_err(), "no channel file, refused");
    }

}
