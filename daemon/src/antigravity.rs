//! Google Antigravity (AGY), run through its own headless CLI: `agy -p --output-format stream-json`.
//!
//! Section 6 of the Antigravity terms allows running the unmodified harness through its supported
//! interfaces, including calling the CLI in headless mode from another harness
//! (docs/harnesses/antigravity-terms.md). Overseer starts the official `agy` binary and reads what
//! it prints. It never reads AGY's sign-in, which AGY keeps in the macOS Keychain, and it never
//! uses AGY as a model proxy.
//!
//! One process runs each turn. AGY prints three kinds of event (antigravity.google/docs/cli/headless):
//! `init` once, `step_update` for each step or piece of text, and `result` once at the end. Every
//! event carries the `conversation_id`. A later turn passes it back with `--conversation <id>`.

use anyhow::{bail, Result};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::adapters::Norm;

/// The program AGY's own installer puts on the Mac (antigravity.google/cli/install.sh).
pub const PROGRAM: &str = "agy";

/// Overseer's permission modes AGY honours in headless mode, with AGY's own name for each
/// (`--mode`). Headless AGY cannot ask Overseer for a permission: a tool its mode does not allow
/// is turned down and the run goes on. So "manual" is not offered, and bypass is never passed.
pub const MODES: &[&str] = &["auto", "acceptEdits", "plan"];

/// AGY's `--effort` levels. Each model takes only some of them, and AGY itself refuses one
/// that its model does not take.
pub const EFFORTS: &[&str] = &["low", "medium", "high", "xhigh", "max"];

/// Overseer's Auto runs shell commands inside agy's own terminal sandbox without asking, as Codex's
/// Auto does in its workspace sandbox: agy's settings for that, for this process only (`--settings`
/// is never saved). Without a sandbox on the Mac agy falls back to asking, which headless refuses.
/// Accept edits does not get it: on every agent that mode asks before a command, and agy cannot ask.
pub const AUTO_SETTINGS: &str = r#"{"enableTerminalSandbox":true,"toolPermission":"proceed-in-sandbox"}"#;

fn agy_mode(mode: &str) -> Option<&'static str> {
    match mode {
        // agy's own Auto is not on every account: without it agy only warns on stderr and goes on in
        // a mode that turns edits down (recorded: reply.meta.json). So Auto is Accept edits with its
        // commands in agy's sandbox (`AUTO_SETTINGS`).
        "auto" | "acceptEdits" => Some("accept-edits"),
        "plan" => Some("plan"),
        _ => None,
    }
}

/// Arguments Overseer sets itself, which never come from anywhere else: the prompt and output
/// shape, the conversation, the mode, and the bypass flag, which Overseer never passes.
pub fn forbidden_arg(arg: &str) -> bool {
    let name = arg.split('=').next().unwrap_or(arg);
    matches!(name,
        "-p" | "--print" | "--prompt" | "--output-format" | "--input-format"
        | "-c" | "--continue" | "--conversation" | "--mode" | "--sandbox" | "--settings" | "--dangerously-skip-permissions")
}

/// The arguments for one turn. The prompt goes as `--prompt=<text>`, so text that starts with a
/// dash is never read as an option.
pub fn launch_args(prompt: &str, model: Option<&str>, effort: Option<&str>, mode: Option<&str>, resume: Option<&str>) -> Result<Vec<String>> {
    let mut args = vec![format!("--prompt={prompt}"), "--output-format".into(), "stream-json".into()];
    if let Some(m) = model {
        args.extend(["--model".into(), m.into()]);
    }
    if let Some(e) = effort {
        if !EFFORTS.contains(&e) {
            bail!("antigravity does not take reasoning effort {e:?} (choose {})", EFFORTS.join(", "));
        }
        args.extend(["--effort".into(), e.into()]);
    }
    if let Some(m) = mode {
        let Some(flag) = agy_mode(m) else {
            bail!("antigravity does not take permission mode {m:?} (choose {})", MODES.join(", "));
        };
        args.extend(["--mode".into(), flag.into()]);
        if m == "auto" {
            args.extend(["--sandbox".into(), "--settings".into(), AUTO_SETTINGS.into()]);
        }
    }
    if let Some(id) = resume.filter(|id| !id.is_empty()) {
        args.extend(["--conversation".into(), id.into()]);
    }
    Ok(args)
}

fn text(v: &Value) -> String {
    v.as_str().map(str::to_string).unwrap_or_default()
}

/// The conversation an event belongs to: on the event itself, or inside its payload.
fn conversation(v: &Value, payload: &Value) -> Option<String> {
    v["conversation_id"].as_str().or(payload["conversation_id"].as_str()).filter(|id| !id.is_empty()).map(str::to_string)
}

/// One line of AGY's stream-json output as Overseer's normalized events. Only AGY's typed fields
/// are read. AGY's error text has no typed kind, so an error is "other": Overseer does not guess
/// a usage limit or a sign-in problem from its words.
pub fn parse(v: &Value) -> Vec<Norm> {
    let event = v["event"].as_str().unwrap_or_default();
    let mut out = Vec::new();
    match event {
        "init" => {
            let init = &v["init"];
            if let Some(id) = conversation(v, init) {
                out.push(Norm::Session(id));
            }
            out.push(Norm::Running);
        }
        "step_update" => {
            let step = &v["step_update"];
            let main = conversation(v, step);
            if let Some(id) = main.clone() {
                out.push(Norm::Session(id));
            }
            let state = text(&step["state"]);
            match step["step_type"].as_str().unwrap_or_default() {
                "agent_response" => {
                    let delta = text(&step["text_delta"]);
                    let done = state == "DONE";
                    if done || !delta.is_empty() {
                        out.push(Norm::StepText { text: delta, done });
                    }
                    // Each model call's own tokens. The result's are the whole conversation's, earlier
                    // turns included (recorded: resume.jsonl), so they are never counted.
                    let used = &step["usage"];
                    if used.is_object() {
                        out.push(Norm::Usage(json!({"usage": {"input_tokens": used["input_tokens"], "output_tokens": used["output_tokens"],
                            "cache_read_input_tokens": used["cache_read_tokens"]}})));
                    }
                }
                "tool" => {
                    let info = &step["tool_info"];
                    let name = info["name"].as_str().or(step["tool_name"].as_str()).unwrap_or("tool").to_string();
                    let id = format!("{}:{}", main.as_deref().unwrap_or_default(), step["step_index"]);
                    let failed = info["error"].is_object();
                    let status = if failed { "failed" } else if state == "DONE" { "completed" } else { "running" };
                    if name == "write_file" && status == "completed" {
                        if let Some(path) = info["parameters"]["Path"].as_str() {
                            out.push(Norm::FileChange { paths: vec![path.to_string()], kind: "write".into(), confidence: "tool-input" });
                        }
                    }
                    let error = info["error"]["message"].as_str();
                    let output = if failed { error } else { info["output"].as_str() };
                    out.push(Norm::Tool { name, id: Some(id.clone()), summary: crate::adapters::truncate(&format!("{} [{status}]", info["parameters"]), 1000) });
                    out.push(Norm::ToolDetail {
                        id,
                        input: Some(info["parameters"].clone()).filter(|p| !p.is_null()),
                        output: output.map(|o| crate::adapters::truncate(o, 8192)),
                        status: Some(status.into()),
                        is_error: failed,
                        // AGY reports no exit code as a field of its own.
                        exit_code: None,
                    });
                }
                _ => {}
            }
            for sub in step["subagent_info"]["subagents"].as_array().into_iter().flatten() {
                let Some(child) = sub["conversation_id"].as_str().filter(|id| !id.is_empty()) else { continue };
                out.push(Norm::Child {
                    native_id: child.to_string(),
                    parent_native: main.clone(),
                    title: sub["role"].as_str().or(sub["type_name"].as_str()).map(str::to_string),
                    status: None,
                    text: None,
                    only_if_known: false,
                    evidence: format!("antigravity subagent_info for step {}", step["step_index"]),
                });
            }
        }
        "result" => {
            let result = &v["result"];
            if let Some(id) = conversation(v, result) {
                out.push(Norm::Session(id));
            }
            if let Some(reply) = result["response"].as_str().filter(|r| !r.is_empty()) {
                out.push(Norm::FinalText(reply.to_string()));
            }
            // What headless agy refused because it cannot ask (recorded: command-refused.jsonl). The
            // run still ends as a SUCCESS, and a refused step as DONE with no error of its own.
            let denied: Vec<String> = result["denied_actions"].as_array().into_iter().flatten()
                .filter_map(|a| a["action"].as_str().or(a["display_name"].as_str())).map(str::to_string).collect();
            if !denied.is_empty() {
                out.push(Norm::Refused(denied));
            }
            let status = text(&result["status"]);
            match status.as_str() {
                // A stopped turn is an ERROR whose typed reason says so (recorded: interrupt.jsonl).
                _ if result["finished_reason"] == "interrupted" => out.push(Norm::TurnDone { ok: false, summary: Some("Stopped".into()) }),
                "SUCCESS" => out.push(Norm::TurnDone { ok: true, summary: None }),
                "ERROR" | "INVALID" => {
                    let message = result["error"].as_str().filter(|m| !m.is_empty()).unwrap_or("Antigravity ended the turn with an error.");
                    out.push(Norm::Error { class: "other".into(), message: crate::adapters::truncate(message, 2000), semantic_authority: false });
                    out.push(Norm::TurnDone { ok: false, summary: Some(crate::adapters::truncate(message, 400)) });
                }
                "CANCELED" | "INTERRUPTED" => out.push(Norm::TurnDone { ok: false, summary: Some("Stopped".into()) }),
                _ => {}
            }
        }
        _ => {}
    }
    if out.is_empty() {
        out.push(Norm::Ignored);
    }
    out
}

/// Whether this computer's Antigravity is signed in, as `agy models` answers. It makes no turn.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum SignIn {
    In,
    Out,
    /// It failed for another reason (no connection, a timeout): neither is known from it.
    Unknown,
}

/// What agy 1.5.21 (the pinned version) says on stderr, with exit code 1, when it is signed out.
/// AGY has no sign-in status command and no typed error, so this exact sentence is the only sign
/// of it; a pin bump checks it again (fixtures/transcripts/antigravity/models-signed-out.stderr.txt).
const SIGNED_OUT: &str = "Error: Please sign in to view available models.";

pub fn sign_in_of(code: Option<i32>, stdout: &str, stderr: &str) -> SignIn {
    let lists_models = stdout.lines().any(|l| l.split_once('\t').is_some_and(|(id, name)| !id.trim().is_empty() && !name.trim().is_empty()));
    match code {
        Some(0) if lists_models => SignIn::In,
        Some(c) if c != 0 && stderr.lines().any(|l| l.trim().starts_with(SIGNED_OUT)) => SignIn::Out,
        _ => SignIn::Unknown,
    }
}

/// Asks the installed agy, bounded by `timeout`.
pub fn sign_in(program: &Path, env: &BTreeMap<String, String>, timeout: Duration) -> SignIn {
    let child = Command::new(program).arg("models").current_dir(crate::adapters::neutral_dir()).env_clear().envs(env)
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn();
    let Ok(mut child) = child else { return SignIn::Unknown };
    let deadline = Instant::now() + timeout;
    // The answer is a few lines, well within a pipe's buffer, so it is read once agy has ended.
    let code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code(),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return SignIn::Unknown;
            }
        }
    };
    let read = |pipe: Option<&mut dyn Read>| {
        let mut text = String::new();
        if let Some(p) = pipe {
            let _ = p.take(64 * 1024).read_to_string(&mut text);
        }
        text
    };
    let stdout = read(child.stdout.as_mut().map(|p| p as &mut dyn Read));
    let stderr = read(child.stderr.as_mut().map(|p| p as &mut dyn Read));
    sign_in_of(code, &stdout, &stderr)
}

/// Whether a tool step is what a `denied_actions` entry names: agy calls its shell tool
/// `run_command` and that permission `command`; the others carry the tool's own name.
pub fn is_action(tool: &str, action: &str) -> bool {
    tool == action || (action == "command" && tool == "run_command")
}

/// What agy refused in a turn, in a few words.
pub fn refused_words(actions: &[String]) -> String {
    let commands = actions.iter().filter(|a| *a == "command").count();
    match (commands, actions.len() - commands) {
        (1, 0) => "Antigravity refused a command".into(),
        (n, 0) => format!("Antigravity refused {n} commands"),
        (0, 1) => "Antigravity refused a step".into(),
        (_, _) => format!("Antigravity refused {} steps", actions.len()),
    }
}

pub fn capabilities() -> Value {
    json!({
        "transport": "agy -p --output-format stream-json (Antigravity's headless CLI; one process per turn)",
        "launch": "supported", "output": "supported (step_update text and tool steps, result)",
        "follow_up": "supported (--conversation <id>)", "interrupt": "supported (SIGINT)", "resume": "supported (--conversation <id>)",
        "approvals": "unsupported (headless AGY turns down what its mode does not allow; it cannot ask)",
        "file_activity": "partial (tool steps)", "children": "partial (subagent_info conversation ids)",
        "usage": "supported (each model call's tokens)", "quota": "partial (AGY reports no typed limit kind; its error text is shown, not classified)",
        "model": "supported (--model, per turn; agy models lists them)", "effort": "supported (--effort, per turn)",
        "permission_mode": "supported (acceptEdits and plan as --mode; Auto is acceptEdits with commands in agy's sandbox, because agy's own Auto is not on every account; never --dangerously-skip-permissions)", "images": "unsupported",
        "account_login": "this computer's Antigravity sign-in only (AGY keeps it in the Keychain; Overseer never reads it)",
        "verification": "stream-json parsing from recordings of real agy 1.5.21 runs (fixtures/transcripts/antigravity)"
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_turn_passes_prompt_model_effort_mode_and_conversation_as_agy_names_them() {
        let args = launch_args("-not an option", Some("gemini-4-neon-low"), Some("low"), Some("acceptEdits"), Some("c-1")).unwrap();
        assert_eq!(args, ["--prompt=-not an option", "--output-format", "stream-json", "--model", "gemini-4-neon-low",
            "--effort", "low", "--mode", "accept-edits", "--conversation", "c-1"]);
        assert_eq!(launch_args("hi", None, None, None, None).unwrap(), ["--prompt=hi", "--output-format", "stream-json"]);
    }

    #[test]
    fn only_auto_runs_commands_in_agys_sandbox() {
        let of = |mode| launch_args("hi", None, None, Some(mode), None).unwrap();
        assert_eq!(of("auto")[3..], ["--mode", "accept-edits", "--sandbox", "--settings", AUTO_SETTINGS]);
        assert_eq!(serde_json::from_str::<Value>(AUTO_SETTINGS).unwrap(), json!({"enableTerminalSandbox": true, "toolPermission": "proceed-in-sandbox"}));
        assert_eq!(of("acceptEdits")[3..], ["--mode", "accept-edits"]);
        assert_eq!(of("plan")[3..], ["--mode", "plan"]);
    }

    #[test]
    fn ask_first_and_unknown_efforts_are_refused_and_bypass_never_passes() {
        assert!(launch_args("hi", None, None, Some("manual"), None).is_err());
        assert!(launch_args("hi", None, None, Some("bypassPermissions"), None).is_err());
        assert!(launch_args("hi", None, Some("turbo"), None, None).is_err());
        for arg in ["--dangerously-skip-permissions", "--mode=auto", "-p", "--prompt=x", "--conversation", "-c", "--output-format=json"] {
            assert!(forbidden_arg(arg), "{arg}");
        }
        assert!(forbidden_arg("--sandbox=false") && forbidden_arg("--settings") && !forbidden_arg("--add-dir"));
    }

    fn recorded(text: &str) -> Vec<Norm> {
        text.lines().flat_map(|l| parse(&serde_json::from_str(l).unwrap())).collect()
    }

    /// Recorded from agy 1.5.21 (fixtures/transcripts/antigravity/record.py).
    #[test]
    fn a_recorded_write_reads_as_its_tool_file_message_and_tokens() {
        let out = recorded(include_str!("../../fixtures/transcripts/antigravity/tool-write.jsonl"));
        assert_eq!(out.last(), Some(&Norm::TurnDone { ok: true, summary: None }));
        assert!(out.contains(&Norm::FileChange { paths: vec!["{{CWD}}".into()], kind: "write".into(), confidence: "tool-input" }));
        let statuses: Vec<_> = out.iter().filter_map(|n| match n { Norm::ToolDetail { status, .. } => status.clone(), _ => None }).collect();
        assert_eq!(statuses, ["running", "completed"]);
        let words: String = out.iter().filter_map(|n| match n { Norm::StepText { text, .. } => Some(text.as_str()), _ => None }).collect();
        assert!(out.contains(&Norm::FinalText(words)), "the streamed pieces are the reply agy repeats at the end");
        let input: i64 = out.iter().filter_map(|n| match n { Norm::Usage(u) => u["usage"]["input_tokens"].as_i64(), _ => None }).sum();
        assert_eq!(input, 26472);
    }

    #[test]
    fn a_resumed_turn_counts_only_its_own_tokens() {
        let out = recorded(include_str!("../../fixtures/transcripts/antigravity/resume.jsonl"));
        let input: Vec<_> = out.iter().filter_map(|n| match n { Norm::Usage(u) => u["usage"]["input_tokens"].as_i64(), _ => None }).collect();
        assert_eq!(input, [25209], "never the result's 50398, which holds the first turn's too");
    }

    #[test]
    fn a_stopped_turn_is_stopped_and_an_unknown_model_is_agys_own_error() {
        let stopped = recorded(include_str!("../../fixtures/transcripts/antigravity/interrupt.jsonl"));
        assert_eq!(stopped.last(), Some(&Norm::TurnDone { ok: false, summary: Some("Stopped".into()) }));
        assert!(!stopped.iter().any(|n| matches!(n, Norm::Error { .. })));
        let unknown = recorded(include_str!("../../fixtures/transcripts/antigravity/unknown-model.jsonl"));
        assert!(unknown.iter().any(|n| matches!(n, Norm::Error { class, message, .. } if class == "other" && message.contains("no-such-model"))));
        assert!(matches!(unknown.last(), Some(Norm::TurnDone { ok: false, .. })));
    }

    /// One turn Overseer ran in Auto: both commands ran in agy's sandbox, with nothing refused.
    #[test]
    fn recorded_commands_in_the_sandbox_read_as_run() {
        let text = include_str!("../../fixtures/transcripts/antigravity/sandbox-commit.jsonl");
        let init: Value = serde_json::from_str(text.lines().next().unwrap()).unwrap();
        assert_eq!(init["init"]["permission_mode"], "proceed-in-sandbox");
        let out = recorded(text);
        let ran: Vec<_> = out.iter().filter_map(|n| match n {
            Norm::ToolDetail { input: Some(i), output: Some(o), status: Some(s), is_error: false, .. } => Some((i["CommandLine"].as_str()?, o.contains("exited with code 0"), s.as_str())),
            _ => None,
        }).collect();
        assert_eq!(ran, [("git rev-parse HEAD > head.txt", true, "completed"), ("git add head.txt && git commit -m \"add head.txt\"", true, "completed")]);
        assert!(!out.iter().any(|n| matches!(n, Norm::Refused(_))));
        assert_eq!(out.last(), Some(&Norm::TurnDone { ok: true, summary: None }));
    }

    #[test]
    fn a_recorded_refusal_is_said_before_the_turn_ends() {
        let out = recorded(include_str!("../../fixtures/transcripts/antigravity/command-refused.jsonl"));
        let at = out.iter().position(|n| *n == Norm::Refused(vec!["command".into()])).expect("the typed refusal");
        assert!(matches!(out[at + 1], Norm::TurnDone { .. }));
        assert!(is_action("run_command", "command") && is_action("write_file", "write_file") && !is_action("write_file", "command"));
        assert_eq!(refused_words(&["command".into()]), "Antigravity refused a command");
        assert_eq!(refused_words(&["command".into(), "command".into()]), "Antigravity refused 2 commands");
        assert_eq!(refused_words(&["command".into(), "write_file".into()]), "Antigravity refused 2 steps");
        for done in [include_str!("../../fixtures/transcripts/antigravity/reply.jsonl"), include_str!("../../fixtures/transcripts/antigravity/tool-write.jsonl")] {
            assert!(!recorded(done).iter().any(|n| matches!(n, Norm::Refused(_))));
        }
    }

    /// Both answers are agy 1.5.21's own, recorded: signed in, and with an empty home folder.
    #[test]
    fn signed_in_and_out_are_what_agy_models_answers_and_nothing_else_is_a_sign_out() {
        let models = include_str!("../../fixtures/transcripts/antigravity/models.stdout.txt");
        let out = include_str!("../../fixtures/transcripts/antigravity/models-signed-out.stderr.txt");
        assert_eq!(sign_in_of(Some(0), models, "Fetching available models...\n"), SignIn::In);
        assert_eq!(sign_in_of(Some(1), "", out), SignIn::Out);
        assert_eq!(sign_in_of(Some(1), "", "Fetching available models...\n"), SignIn::Unknown);
        assert_eq!(sign_in_of(Some(0), "", ""), SignIn::Unknown);
        assert_eq!(sign_in_of(None, models, ""), SignIn::Unknown);
    }

    #[test]
    fn a_program_that_hangs_or_is_missing_leaves_the_sign_in_unknown() {
        let env = BTreeMap::from([("PATH".to_string(), "/usr/bin:/bin".to_string())]);
        assert_eq!(sign_in(Path::new("/nonexistent/agy"), &env, Duration::from_secs(1)), SignIn::Unknown);
        let dir = tempfile::tempdir().unwrap();
        let program = dir.path().join("agy");
        std::fs::write(&program, "#!/bin/sh\nexec sleep 30\n").unwrap();
        std::fs::set_permissions(&program, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let started = Instant::now();
        assert_eq!(sign_in(&program, &env, Duration::from_millis(200)), SignIn::Unknown);
        assert!(started.elapsed() < Duration::from_secs(20));
    }

    #[test]
    fn overseer_modes_agy_honours_are_exactly_the_ones_it_takes() {
        for mode in ["auto", "acceptEdits", "plan", "manual"] {
            assert_eq!(crate::overseer::modes::honours("antigravity", mode), MODES.contains(&mode), "{mode}");
        }
    }
}
