//! Per-turn Pi configuration and native process isolation.
use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::net::{Ipv4Addr, SocketAddrV4};
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub const VERSION: &str = "1.11.0";

#[derive(Serialize, Deserialize)]
pub struct Launch {
    pub prompt: String,
    pub model: String,
    pub url: String,
    pub context: u64,
    pub reserve: u64,
    pub read_only: bool,
    pub session: Option<String>,
    pub runtime_path: String,
}

impl Launch {
    pub(crate) fn saved_session(&self, state: &Path, id: &str) -> Result<()> {
        let path = session_file(&state.join("sessions"), id)?;
        validate_transcript(&path, id)
    }

    pub(crate) fn command(
        &self,
        program: &Path,
        state: &Path,
        workspace: &Path,
    ) -> Result<Command> {
        let port = loopback_port(&self.url)?;
        if self.context == 0 || self.reserve == 0 || self.reserve >= self.context / 2 {
            bail!("Pi requires a measured model window with space for a response");
        }
        let workspace = workspace
            .canonicalize()
            .context("locating the Pi workspace")?;
        private_dir(state)?;
        let state = state.canonicalize().context("locating private Pi state")?;
        let agent = state.join("agent");
        let home = state.join("home");
        let sessions = state.join("sessions");
        for path in [&agent, &home, &sessions] {
            private_dir(path)?;
        }
        let profile = json!({"providers":{"ollama":{
            "baseUrl":format!("{}/v1", self.url),
            "api":"openai-completions",
            "apiKey":"ollama",
            "models":[{
                "id": self.model, "name": self.model, "reasoning":false, "input":["text"],
                "contextWindow":self.context, "maxTokens":self.reserve,
                "samplingParams":{"reasoning_effort":"none"},
                "compat":{"supportsStore":false,"supportsDeveloperRole":false,"supportsReasoningEffort":false,
                    "supportsUsageInStreaming":true,"maxTokensField":"max_tokens"}
            }]
        }}});
        let settings = json!({
            "compaction":{"enabled":true, "reserveTokens":self.reserve * 2, "keepRecentTokens":self.reserve},
            "retry":{"enabled":false},
            "defaultThinkingLevel":"off"
        });
        fs::write(agent.join("models.json"), serde_json::to_vec(&profile)?)?;
        fs::write(agent.join("settings.json"), serde_json::to_vec(&settings)?)?;
        let policy = agent.join("overseer-policy.ts");
        fs::write(&policy, include_str!("workspace_policy.ts"))?;

        let mut command = sandbox(
            port,
            &state,
            (!self.read_only).then_some(workspace.as_path()),
        )?;
        let session = self
            .session
            .as_deref()
            .map(|id| {
                let path = session_file(&sessions, id)?;
                validate_transcript(&path, id)?;
                Ok::<_, anyhow::Error>(path)
            })
            .transpose()?;
        let tools = if self.read_only {
            "read,ls"
        } else {
            "read,ls,edit,write"
        };
        command
            .arg(program)
            .args([
                "--mode",
                "rpc",
                "--offline",
                "--no-extensions",
                "--no-mcp",
                "--no-skills",
                "--no-prompt-templates",
                "--no-themes",
                "--no-context-files",
                "--provider",
                "ollama",
                "--model",
                &self.model,
                "--thinking",
                "off",
                "--tools",
                tools,
            ])
            .arg("-e")
            .arg(policy)
            .arg("--agent-dir")
            .arg(agent)
            .arg("--session-dir")
            .arg(sessions);
        if let Some(session) = session {
            command.arg("--session").arg(session);
        }
        command
            .env_clear()
            .env("HOME", &home)
            .env("TMPDIR", &home)
            .env("PATH", &self.runtime_path)
            .env("OVERSEER_PI_WORKSPACE", &workspace)
            .env(
                "OVERSEER_PI_WRITES",
                if self.read_only { "deny" } else { "ask" },
            )
            .current_dir(state)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        Ok(command)
    }
}

pub(crate) fn state_matches(launch: &Launch, state: &Value) -> bool {
    let model = &state["model"];
    let base = format!("{}/v1", launch.url);
    model["id"] == launch.model
        && model["provider"] == "ollama"
        && model["api"] == "openai-completions"
        && model["baseUrl"] == base
        && model["contextWindow"] == launch.context
        && model["maxTokens"] == launch.reserve
        && state["thinkingLevel"] == "off"
        && state["isStreaming"] == false
        && state["isCompacting"] == false
        && state["autoCompactionEnabled"] == true
}

fn private_dir(path: &Path) -> Result<()> {
    if !path.exists() {
        let mut builder = fs::DirBuilder::new();
        builder.mode(0o700);
        builder.create(path).context("creating private Pi state")?;
    }
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_dir() || metadata.permissions().mode() & 0o077 != 0 {
        bail!("Pi state must be a private directory");
    }
    Ok(())
}

pub(crate) fn valid_session(id: &str) -> bool {
    let groups: Vec<_> = id.split('-').collect();
    groups.iter().map(|part| part.len()).eq([8, 4, 4, 4, 12])
        && groups
            .iter()
            .all(|part| part.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

fn session_file(dir: &Path, id: &str) -> Result<PathBuf> {
    if !valid_session(id) {
        bail!("Pi reported an invalid native session ID");
    }
    let suffix = format!("_{id}.jsonl");
    let mut found = None;
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if !entry.file_name().to_string_lossy().ends_with(&suffix) {
            continue;
        }
        if !entry.file_type()?.is_file() || found.is_some() {
            bail!("Pi session is not a unique regular file");
        }
        found = Some(entry.path());
    }
    found.ok_or_else(|| anyhow!("Pi session is missing from this run"))
}

fn validate_transcript(path: &Path, id: &str) -> Result<()> {
    let invalid = || anyhow!("Pi session transcript is incomplete or invalid");
    let file = fs::File::open(path).context("opening the saved Pi session")?;
    let mut reader = BufReader::new(file);
    let mut line = Vec::new();
    let header = transcript_line(&mut reader, &mut line)?.ok_or_else(invalid)?;
    if header["type"] != "session"
        || header["id"] != id
        || header["version"] != 3
        || !header["cwd"].is_string()
        || !header["timestamp"].is_string()
    {
        return Err(invalid());
    }
    let mut user = false;
    let mut assistant = false;
    let mut entries = HashSet::new();
    while let Some(entry) = transcript_line(&mut reader, &mut line)? {
        let entry_id = entry["id"]
            .as_str()
            .filter(|value| !value.is_empty())
            .ok_or_else(invalid)?;
        let kind = entry["type"]
            .as_str()
            .filter(|value| !value.is_empty() && *value != "session");
        let parent = entry.get("parentId").ok_or_else(invalid)?;
        if kind.is_none()
            || !entry["timestamp"].is_string()
            || (!parent.is_null()
                && !parent
                    .as_str()
                    .is_some_and(|parent| entries.contains(parent)))
            || !entries.insert(entry_id.to_string())
        {
            return Err(invalid());
        }
        if kind == Some("message") {
            let role = entry["message"]["role"].as_str().ok_or_else(invalid)?;
            user |= role == "user";
            assistant |= role == "assistant";
        }
    }
    if !user || !assistant {
        return Err(invalid());
    }
    Ok(())
}

fn transcript_line(reader: &mut impl BufRead, line: &mut Vec<u8>) -> Result<Option<Value>> {
    line.clear();
    let size = reader
        .take(crate::process::MAX_LINE + 1)
        .read_until(b'\n', line)?;
    if size == 0 {
        return Ok(None);
    }
    if size as u64 > crate::process::MAX_LINE || line.last() != Some(&b'\n') {
        bail!("Pi session transcript has an incomplete or oversized entry");
    }
    let entry = serde_json::from_slice(line)
        .map_err(|_| anyhow!("Pi session transcript has an invalid JSON entry"))?;
    Ok(Some(entry))
}

/// Accept only an HTTP endpoint on numeric IPv4 loopback.
pub fn loopback_port(url: &str) -> Result<u16> {
    let invalid = || anyhow!("Pi requires a valid numeric IPv4 HTTP loopback Ollama address");
    let authority = url.strip_prefix("http://").ok_or_else(invalid)?;
    if authority == Ipv4Addr::LOCALHOST.to_string() {
        return Ok(80);
    }
    let address = authority.parse::<SocketAddrV4>().map_err(|_| invalid())?;
    if *address.ip() != Ipv4Addr::LOCALHOST || address.port() == 0 {
        return Err(invalid());
    }
    Ok(address.port())
}

fn sandbox(port: u16, state: &Path, writer: Option<&Path>) -> Result<Command> {
    if !cfg!(target_os = "macos") {
        bail!("Pi requires the macOS network sandbox");
    }
    let mut command = Command::new("/usr/bin/sandbox-exec");
    let private = sandbox_path(state)?;
    let mut policy = format!(
        "(version 1)(allow default)(deny network*)(allow network-outbound (remote ip \"localhost:{port}\"))\n        (deny file-write*)(allow file-write* (subpath {private}) (literal \"/dev/null\"))"
    );
    if let Some(root) = writer {
        let workspace = sandbox_path(root)?;
        let git = sandbox_path(&root.join(".git"))?;
        policy.push_str(&format!(
            "(allow file-write* (subpath {workspace}))(deny file-write* (subpath {git}))"
        ));
    }
    command.args(["-p", &policy]);
    Ok(command)
}

fn sandbox_path(path: &Path) -> Result<String> {
    let path = path
        .to_str()
        .filter(|path| !path.chars().any(char::is_control))
        .ok_or_else(|| {
            anyhow!("Pi requires a workspace and state path supported by the sandbox")
        })?;
    Ok(serde_json::to_string(path)?)
}
