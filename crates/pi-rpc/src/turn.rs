//! One Pi RPC prompt, with approval and cancellation under the supervisor's control.
use crate::process::{blocking_ui_request, dialog_id, Frame, Process};
use crate::profile::{state_matches, valid_session, Launch};
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant};

pub fn run(
    launch: &Launch,
    program: &Path,
    state: &Path,
    workspace: &Path,
    output: &mut impl Write,
) -> Result<bool> {
    let workspace = workspace.canonicalize()?;
    let mut process = Process::start(&mut launch.command(program, state, &workspace)?)?;
    let commands = process.call("get_commands")?;
    if !commands["commands"].as_array().is_some_and(|commands| {
        commands.len() == 1
            && commands[0]["name"] == "overseer-workspace-policy"
            && commands[0]["source"] == "extension"
    }) {
        bail!("Pi did not load Overseer's workspace policy");
    }
    let session = process.call("get_state")?;
    if !state_matches(launch, &session) {
        bail!("Pi did not select the guarded local Ollama model and context");
    }
    let id = session["sessionId"]
        .as_str()
        .filter(|id| valid_session(id))
        .ok_or_else(|| anyhow!("Pi did not report a valid native session ID"))?;
    if launch.session.as_deref().is_some_and(|prior| prior != id) {
        bail!("Pi opened the wrong native session");
    }
    if launch.prompt.starts_with('/') {
        bail!("Pi RPC takes a message without a leading slash command");
    }
    process.send(json!({"type":"prompt","id":"prompt","message":launch.prompt}))?;
    let mut turn = Turn {
        launch,
        process,
        output,
        workspace,
        pending: None,
        dialogs: HashSet::new(),
        approvals: HashSet::new(),
        had_tools: false,
        abort_at: None,
        failed: false,
        writes: HashMap::new(),
    };
    let result = turn.events().and_then(|ok| {
        if !ok {
            return Ok(None);
        }
        let stats = turn.process.call("get_session_stats")?;
        if stats["sessionId"] != id || !stats["sessionFile"].is_string() {
            bail!("Pi did not save this turn in the run's native session");
        }
        Ok(Some(stats))
    });
    turn.process.stop();
    let recover = launch.session.is_none() && (turn.had_tools || turn.abort_at.is_some());
    if !matches!(result, Ok(Some(_))) && recover && launch.saved_session(state, id).is_ok() {
        emit(turn.output, json!({"event":"session","id":id}))?;
    }
    let stats = result?;
    let ok = stats.is_some();
    if let Some(stats) = stats {
        launch.saved_session(state, id)?;
        emit(turn.output, json!({"event":"session","id":id}))?;
        let context = &stats["contextUsage"];
        if let Some(tokens) = context["tokens"].as_u64() {
            if context["contextWindow"] == launch.context {
                emit(
                    turn.output,
                    json!({"event":"context","used":tokens,"window":launch.context}),
                )?;
            }
        }
    }
    emit(turn.output, json!({"event":"done","ok":ok}))?;
    Ok(ok)
}

struct Approval {
    id: String,
    tool_id: String,
    deadline: Instant,
}

struct WriteTool {
    name: String,
    path: String,
    arguments: Value,
}

struct Turn<'a, W> {
    launch: &'a Launch,
    process: Process,
    output: &'a mut W,
    workspace: PathBuf,
    pending: Option<Approval>,
    dialogs: HashSet<String>,
    approvals: HashSet<String>,
    had_tools: bool,
    abort_at: Option<Instant>,
    failed: bool,
    writes: HashMap<String, WriteTool>,
}

impl<W: Write> Turn<'_, W> {
    fn events(&mut self) -> Result<bool> {
        loop {
            let deadline = self
                .abort_at
                .or_else(|| self.pending.as_ref().map(|request| request.deadline));
            let frame = match deadline {
                Some(deadline) => {
                    let remaining = deadline.checked_duration_since(Instant::now());
                    match remaining
                        .and_then(|remaining| self.process.frames.recv_timeout(remaining).ok())
                    {
                        Some(frame) => frame,
                        None if self.abort_at.is_some() => return Ok(false),
                        None => {
                            self.reject_dialog(None, "Pi workspace approval expired")?;
                            continue;
                        }
                    }
                }
                None => self.process.frames.recv()?,
            };
            match frame {
                Frame::Pi(value) => {
                    if let Some(ok) = self.pi_event(&value)? {
                        return Ok(ok);
                    }
                }
                Frame::Supervisor(value) => self.control(&value)?,
                Frame::PiClosed if self.abort_at.is_some() => return Ok(false),
                Frame::PiClosed => bail!("Pi RPC closed before the turn settled"),
                Frame::SupervisorClosed => bail!("Pi supervisor disconnected"),
            }
        }
    }

    fn control(&mut self, value: &Value) -> Result<()> {
        match value["type"].as_str() {
            Some("abort") if self.abort_at.is_none() => self.abort(None)?,
            Some("permission_reply") => {
                if let Some(request) = self.pending.take_if(|request| value["id"] == request.id) {
                    if Instant::now() >= request.deadline {
                        self.reject_dialog(Some(&request.id), "Pi workspace approval expired")?;
                    } else {
                        self.reply(
                            &request.id,
                            value["allow"] == true && self.abort_at.is_none(),
                        )?;
                    }
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn reply(&mut self, id: &str, allow: bool) -> Result<()> {
        self.process
            .send(json!({"type":"extension_ui_response","id":id,"confirmed":allow}))
    }

    fn pi_event(&mut self, value: &Value) -> Result<Option<bool>> {
        match value["type"].as_str() {
            Some("response") if value["id"] == "prompt" => {
                if value["success"] != true || value["command"] != "prompt" {
                    bail!("Pi refused the message");
                }
            }
            Some("agent_start") => emit(self.output, json!({"event":"running"}))?,
            Some("message_update") => {
                let update = &value["assistantMessageEvent"];
                if update["type"] == "text_delta" {
                    emit(self.output, json!({"event":"delta","text":update["delta"]}))?;
                }
            }
            Some("message_end") => self.message(&value["message"])?,
            Some("extension_ui_request") if blocking_ui_request(value) => {
                self.request_approval(value)?
            }
            Some("tool_execution_start") => {
                self.had_tools = true;
                if let (Some(id), Some(tool @ ("edit" | "write")), Some(path)) = (
                    value["toolCallId"].as_str(),
                    value["toolName"].as_str(),
                    value["args"]["path"].as_str(),
                ) {
                    self.writes.insert(
                        id.to_string(),
                        WriteTool {
                            name: tool.to_string(),
                            path: path.to_string(),
                            arguments: value["args"].clone(),
                        },
                    );
                }
                emit(
                    self.output,
                    json!({"event":"tool","id":value["toolCallId"],"name":value["toolName"],"input":value["args"]}),
                )?;
            }
            Some("tool_execution_end") => {
                if self
                    .pending
                    .as_ref()
                    .is_some_and(|request| value["toolCallId"] == request.tool_id)
                {
                    self.reject_dialog(None, "Pi ended a tool while its approval was pending")?;
                }
                if let Some(tool) = value["toolCallId"]
                    .as_str()
                    .and_then(|id| self.writes.remove(id))
                {
                    if value["isError"] == false {
                        emit(
                            self.output,
                            json!({"event":"file_change","tool":tool.name,"path":tool.path}),
                        )?;
                    }
                }
                let result = text_content(&value["result"]["content"]);
                emit(
                    self.output,
                    json!({"event":"tool_end","id":value["toolCallId"],"output":result,"error":value["isError"]}),
                )?;
            }
            Some("compaction_end") if value["aborted"] == false && value["result"].is_object() => {
                self.failed = false;
                emit(
                    self.output,
                    json!({"event":"compacted","reason":value["reason"],"used":value["result"]["tokensBefore"]}),
                )?;
            }
            Some("agent_settled") => {
                if self.pending.is_some() {
                    self.reject_dialog(None, "Pi settled while a workspace approval was pending")?;
                }
                return Ok(Some(
                    !self.failed && self.abort_at.is_none() && value["aborted"] == false,
                ));
            }
            _ => {}
        }
        Ok(None)
    }

    fn message(&mut self, message: &Value) -> Result<()> {
        if message["role"] != "assistant" {
            return Ok(());
        }
        self.failed = matches!(
            message["stopReason"].as_str(),
            Some("error" | "aborted" | "length")
        );
        if self.failed && self.abort_at.is_none() {
            let error = message["errorMessage"]
                .as_str()
                .unwrap_or("Pi stopped before completing the response");
            emit(
                self.output,
                json!({"event":"error","message":error.chars().take(2000).collect::<String>()}),
            )?;
        }
        let text = text_content(&message["content"]);
        if !text.is_empty() {
            emit(self.output, json!({"event":"text","text":text}))?;
        }
        let usage = &message["usage"];
        if let (Some(input), Some(output)) = (usage["input"].as_u64(), usage["output"].as_u64()) {
            emit(
                self.output,
                json!({"event":"usage","model":format!("ollama/{}",self.launch.model),
                "tokens":{"input":input,"output":output,"total":usage["totalTokens"]}}),
            )?;
        }
        Ok(())
    }

    fn request_approval(&mut self, value: &Value) -> Result<()> {
        let id = dialog_id(value);
        if self.abort_at.is_some() {
            return Ok(());
        }
        let Some(id) = id.filter(|id| {
            valid_session(id)
                && !self.dialogs.contains(*id)
                && value["method"] == "confirm"
                && value["title"] == "Overseer workspace change"
                && !self.launch.read_only
                && self.pending.is_none()
        }) else {
            return self.reject_dialog(id, "Pi requested an unsupported or duplicate interaction");
        };
        let request = value["message"]
            .as_str()
            .filter(|text| text.len() <= 12_000)
            .and_then(|text| serde_json::from_str::<Value>(text).ok());
        let Some((tool_id, input)) = request
            .as_ref()
            .and_then(|request| self.bound_approval(request))
        else {
            return self.reject_dialog(Some(id), "Pi requested an invalid workspace approval");
        };
        self.dialogs.insert(id.to_string());
        self.approvals.insert(tool_id.to_string());
        self.pending = Some(Approval {
            id: id.to_string(),
            tool_id: tool_id.to_string(),
            deadline: Instant::now() + Duration::from_secs(300),
        });
        emit(
            self.output,
            json!({"event":"approval","id":id,"input":input}),
        )
    }

    fn bound_approval<'b>(&self, request: &'b Value) -> Option<(&'b str, &'b Value)> {
        let tool_id = request["toolCallId"].as_str()?;
        let tool = self.writes.get(tool_id)?;
        let input = &request["change"];
        let path = input["path"].as_str()?;
        if self.approvals.contains(tool_id)
            || input["tool"] != tool.name
            || workspace_path(&self.workspace, &tool.path).as_deref() != Some(Path::new(path))
        {
            return None;
        }
        let valid_change = match tool.name.as_str() {
            "write" => {
                input["content"].is_string() && input["content"] == tool.arguments["content"]
            }
            "edit" => matching_edits(&tool.arguments, &input["edits"]),
            _ => false,
        };
        valid_change.then_some((tool_id, input))
    }

    fn reject_dialog(&mut self, id: Option<&str>, message: &str) -> Result<()> {
        emit(self.output, json!({"event":"error","message":message}))?;
        self.abort(id)
    }

    fn abort(&mut self, rejected: Option<&str>) -> Result<()> {
        self.abort_at = Some(Instant::now() + Duration::from_secs(2));
        let pending = self.pending.take();
        if let Some(request) = &pending {
            self.process.cancel_dialog(&request.id)?;
        }
        if let Some(id) =
            rejected.filter(|id| pending.as_ref().is_none_or(|request| request.id != *id))
        {
            self.dialogs.insert(id.to_string());
            self.process.cancel_dialog(id)?;
        }
        self.process.send(json!({"type":"abort","id":"abort"}))
    }
}

fn matching_edits(arguments: &Value, proposed: &Value) -> bool {
    let Some(proposed) = proposed.as_array().filter(|edits| !edits.is_empty()) else {
        return false;
    };
    if !proposed
        .iter()
        .all(|edit| edit["oldText"].is_string() && edit["newText"].is_string())
    {
        return false;
    }

    // Pi 1.11 accepts an array, a single edit, or oldText/newText on the tool itself.
    let raw = &arguments["edits"];
    let parsed = raw
        .as_str()
        .and_then(|text| serde_json::from_str::<Value>(text).ok());
    let raw = parsed.as_ref().unwrap_or(raw);
    let mut expected = match raw {
        Value::Array(edits) => edits.clone(),
        value if value["oldText"].is_string() && value["newText"].is_string() => {
            vec![value.clone()]
        }
        _ => Vec::new(),
    };
    if arguments["oldText"].is_string() && arguments["newText"].is_string() {
        expected.push(json!({"oldText":arguments["oldText"],"newText":arguments["newText"]}));
    }
    expected == *proposed
}

fn workspace_path(workspace: &Path, input: &str) -> Option<PathBuf> {
    let path = workspace.join(input);
    let mut normalized = PathBuf::new();
    for part in path.components() {
        match part {
            Component::ParentDir => {
                normalized.pop();
            }
            Component::CurDir => {}
            other => normalized.push(other.as_os_str()),
        }
    }
    let relative = normalized.strip_prefix(workspace).ok()?;
    if relative.as_os_str().is_empty()
        || relative
            .components()
            .any(|part| part.as_os_str().eq_ignore_ascii_case(".git"))
    {
        return None;
    }
    Some(relative.to_path_buf())
}

fn text_content(content: &Value) -> String {
    let mut text = String::new();
    if let Some(parts) = content.as_array() {
        for part in parts {
            if part["type"] == "text" {
                if let Some(value) = part["text"].as_str() {
                    text.extend(value.chars().take(16_384 - text.chars().count()));
                }
            }
        }
    }
    text
}

fn emit(writer: &mut impl Write, value: Value) -> Result<()> {
    serde_json::to_writer(&mut *writer, &value)?;
    writer.write_all(b"\n")?;
    writer.flush()?;
    Ok(())
}
