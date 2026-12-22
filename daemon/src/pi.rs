//! The opt-in, individual Ollama route to Pi RPC.
use crate::adapters::{Launch, LaunchReq, Norm};
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const HARNESS: &str = "pi";
pub const MODES: &[&str] = &["manual", "plan", "read-only"];
pub const CONTEXT_ENV: &str = "OVERSEER_PI_CONTEXT";
pub const STATE_ENV: &str = "OVERSEER_PI_STATE";

pub fn program() -> Option<PathBuf> {
    if !cfg!(target_os = "macos")
        || std::env::var_os("OVERSEER_ENABLE_PI").as_deref() != Some("1".as_ref())
    {
        return None;
    }
    let path = PathBuf::from(std::env::var_os("OVERSEER_PI_PATH")?);
    if !path.is_absolute() || path.file_name()? != "pi" || !path.is_file() {
        return None;
    }
    let env = BTreeMap::from([
        ("PATH".into(), runtime_path(&path)?),
        ("PI_OFFLINE".into(), "1".into()),
    ]);
    let version = crate::adapters::version::probe(&path, &env, Duration::from_secs(4))?;
    (version == pi_rpc::VERSION).then_some(path)
}

fn runtime_path(program: &Path) -> Option<String> {
    let bin = program.parent()?.to_str()?;
    let path = std::env::var_os("PATH").unwrap_or_default();
    let node = std::env::split_paths(&path)
        .find(|entry| entry.is_absolute() && entry.join("node").is_file());
    let node_bin = node
        .as_deref()
        .and_then(Path::to_str)
        .unwrap_or("/opt/homebrew/bin");
    Some(format!(
        "{bin}:{node_bin}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
    ))
}

pub fn capabilities() -> Value {
    json!({
        "transport":"Pi RPC over stdio (one process per turn)",
        "launch":"opt-in, individual Ollama runs",
        "output":"supported",
        "follow_up":"supported (same private session; queued while working)",
        "interrupt":"supported (RPC abort, then signal)",
        "resume":"supported (same private session)",
        "approvals":"supported (Allow once or Deny for workspace file edits)",
        "file_activity":"supported (workspace file tools)",
        "children":"unsupported", "usage":"supported (Pi's local token counts)",
        "model":"required (installed Ollama model)", "effort":"unsupported",
        "permission_mode":"supported (manual, plan)", "images":"unsupported",
        "quota":"not applicable (local model)", "account_login":"none"
    })
}

pub fn model(value: Option<&str>) -> Result<&str> {
    let tag = value.and_then(|value| value.strip_prefix("ollama/"));
    tag.filter(|tag| {
        !tag.is_empty()
            && tag.len() <= 255
            && tag.as_bytes()[0].is_ascii_alphanumeric()
            && tag
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._:-/".contains(&byte))
            && tag
                .split('/')
                .all(|part| !part.is_empty() && part != "." && part != "..")
            && !tag
                .to_ascii_lowercase()
                .rsplit('/')
                .next()
                .is_some_and(|leaf| {
                    leaf.ends_with(":cloud")
                        || leaf
                            .rsplit_once(':')
                            .is_some_and(|(_, variant)| variant.ends_with("-cloud"))
                })
    })
    .ok_or_else(|| anyhow!("Pi needs an explicitly selected installed local Ollama model"))
}

pub fn require_task(params: &Value, swarm: bool) -> Result<()> {
    if swarm
        || params["auto_routing"] == true
        || params["started_by"] == "overseer"
        || params["workspace_mode"]
            .as_str()
            .is_some_and(|mode| !matches!(mode, "worktree" | "current"))
        || [
            "profile_id",
            "role",
            "mod_experiment",
            "shared_booking",
            "program",
            "args",
            "extra_args",
            "approval_policy",
            "sandbox",
            "resume_native_id",
            "worktree_setup",
        ]
        .iter()
        .any(|key| !params[*key].is_null())
        || params["audit_read_only"] == true
    {
        bail!("Pi runs only as an individual local task with its own workspace policy");
    }
    model(params["model"].as_str())?;
    require_endpoint()?;
    if params["prompt"]
        .as_str()
        .is_some_and(|prompt| prompt.trim_start().starts_with('/'))
    {
        bail!("Pi takes messages without slash commands");
    }
    crate::adapters::check_turn_options(
        HARNESS,
        params["effort"].as_str(),
        params["permission_mode"].as_str(),
        params["images"].as_array().map_or(0, Vec::len),
    )?;
    require_program()?;
    Ok(())
}

pub fn require_message(
    run: &crate::store::Run,
    prompt: &str,
    opts: &crate::daemon::TurnOpts,
) -> Result<()> {
    if opts.clear_model
        || opts
            .model
            .as_ref()
            .is_some_and(|model| Some(model) != run.model.as_ref())
    {
        bail!("Pi follow-ups use the run's guarded local model");
    }
    if prompt.trim_start().starts_with('/') {
        bail!("Pi takes messages without slash commands");
    }
    crate::adapters::check_turn_options(
        HARNESS,
        opts.effort.as_deref(),
        opts.mode.as_deref(),
        opts.images.len(),
    )
}

pub fn require_endpoint() -> Result<String> {
    let url = crate::local::ollama_url()?;
    pi_rpc::loopback_port(&url)?;
    Ok(url)
}

fn require_program() -> Result<PathBuf> {
    program().ok_or_else(|| {
        anyhow!(
            "Pi is disabled or its qualified version {} is unavailable",
            pi_rpc::VERSION
        )
    })
}

pub fn launch(req: &LaunchReq<'_>) -> Result<Launch> {
    if req.program_override.is_some()
        || req.args_override.is_some()
        || !req.extra_args.is_empty()
        || req.resume_at.is_some()
        || req.fork_session
        || req.swarm_tools.is_some()
        || req.swarm_worker
    {
        bail!("Pi accepts only its isolated launch configuration");
    }
    crate::adapters::check_turn_options(
        HARNESS,
        req.effort,
        req.permission_mode,
        req.images.len(),
    )?;
    let program = require_program()?;
    let state = req
        .profile_env
        .get(STATE_ENV)
        .ok_or_else(|| anyhow!("private Pi session directory unavailable"))?;
    let context = req
        .profile_env
        .get(CONTEXT_ENV)
        .and_then(|value| value.parse().ok())
        .ok_or_else(|| anyhow!("guarded Pi model context unavailable"))?;
    let reserve = crate::opencode_bridge::response_reserve(context);
    let read_only = matches!(req.permission_mode, Some("plan" | "read-only"))
        || req.sandbox == Some("read-only");
    let launch = pi_rpc::Launch {
        model: model(req.model)?.to_string(),
        prompt: req.prompt.to_string(),
        url: require_endpoint()?,
        context,
        reserve,
        read_only,
        session: req.resume_session.map(str::to_string),
        runtime_path: runtime_path(&program)
            .ok_or_else(|| anyhow!("Pi runtime path is unavailable"))?,
    };
    Ok(Launch {
        program: std::env::current_exe()?.display().to_string(),
        args: vec![
            "pi-bridge".into(),
            program.display().to_string(),
            state.clone(),
        ],
        initial_stdin: Some(format!("{}\n", serde_json::to_string(&launch)?)),
        close_stdin: false,
        env: BTreeMap::new(),
        thread_config: Value::Null,
    })
}

pub fn main(args: &[String]) -> i32 {
    let mut output = std::io::stdout().lock();
    let result = (|| -> Result<bool> {
        let [program, state] = args else {
            bail!("Pi bridge needs private launch state")
        };
        let mut input = String::new();
        std::io::stdin().lock().read_line(&mut input)?;
        let launch = serde_json::from_str(&input)?;
        pi_rpc::run(
            &launch,
            Path::new(program),
            Path::new(state),
            &std::env::current_dir()?,
            &mut output,
        )
    })();
    match result {
        Ok(true) => 0,
        Ok(false) => 1,
        Err(error) => {
            let _ = writeln!(
                output,
                "{}",
                json!({"event":"error","message":error.to_string()})
            );
            let _ = writeln!(output, "{}", json!({"event":"done","ok":false}));
            1
        }
    }
}

pub fn abort_line() -> String {
    format!("{}\n", json!({"type":"abort"}))
}

pub fn permission_line(id: &str, allow: bool) -> String {
    format!(
        "{}\n",
        json!({"type":"permission_reply","id":id,"allow":allow})
    )
}

pub fn parse(value: &Value) -> Vec<Norm> {
    let text = |key| value[key].as_str().map(str::to_string);
    let Some(event) = value["event"].as_str() else {
        return vec![Norm::Ignored];
    };
    let event = match event {
        "running" => Some(Norm::Running),
        "session" => text("id").map(Norm::Session),
        "delta" => text("text").map(Norm::TextDelta),
        "text" => text("text").map(|text| Norm::Text {
            role: "assistant".into(),
            text,
        }),
        "tool" => {
            let name = text("name").unwrap_or_default();
            let input = &value["input"];
            let summary = input["path"].as_str().unwrap_or_default().to_string();
            let id = text("id");
            let tool = Norm::Tool {
                name,
                id: id.clone(),
                summary,
            };
            let detail = id.map(|id| Norm::ToolDetail {
                id,
                input: Some(input.clone()),
                output: None,
                status: Some("running".into()),
                is_error: false,
                exit_code: None,
            });
            return std::iter::once(tool).chain(detail).collect();
        }
        "tool_end" => text("id").map(|id| {
            let is_error = value["error"] == true;
            let status = if is_error { "error" } else { "completed" };
            Norm::ToolDetail {
                id,
                input: None,
                output: text("output"),
                status: Some(status.into()),
                is_error,
                exit_code: None,
            }
        }),
        "file_change" => text("path").map(|path| Norm::FileChange {
            paths: vec![path],
            kind: text("tool").unwrap_or_default(),
            confidence: "tool-input",
        }),
        "approval" => text("id").map(|request_id| {
            let input = value["input"].clone();
            let tool = input["tool"].as_str().unwrap_or_default().to_string();
            Norm::Permission {
                request_id,
                tool,
                input,
                always: None,
            }
        }),
        "usage" => Some(Norm::Usage(
            json!({"tokens":value["tokens"],"model":value["model"],"cost":0,"local":true}),
        )),
        "context" => Some(Norm::Context(
            json!({"used":value["used"],"window":value["window"]}),
        )),
        "compacted" => Some(Norm::Context(crate::adapters::compaction(
            text("reason").as_deref(),
            value["used"].as_u64(),
            None,
        ))),
        "error" => text("message").map(|message| Norm::Error {
            class: "pi_rpc".into(),
            message,
            semantic_authority: true,
        }),
        "done" => Some(Norm::TurnDone {
            ok: value["ok"] == true,
            summary: None,
        }),
        _ => None,
    };
    event.into_iter().collect()
}
