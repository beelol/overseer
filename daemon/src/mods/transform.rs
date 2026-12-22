//! Run-scoped native result transformation. The harness hook may present bytes,
//! but only the immutable turn snapshot authorizes an installed program. Raw
//! bytes are committed before the isolated operation starts and are never
//! returned by ordinary Mods state reads.
use super::{delivery, error, manifest::ProgramRecipe, references};
use crate::{daemon::{now, Daemon}, store::Run};
use anyhow::{anyhow, bail, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs::OpenOptions, io::{BufRead, BufReader, Read, Write}, os::unix::fs::OpenOptionsExt, path::{Path,PathBuf}, sync::{atomic::AtomicBool, Arc}};

const MAX_STREAM: usize = 1024 * 1024;
const MIN_RAW: usize = 160;

/// The Claude Code versions whose PostToolUse `updatedToolOutput` replacement Overseer has qualified
/// with the installed binary and a synthetic Messages API (AC-272, `daemon/tests/mods_transform_claude.rs`):
/// the replacement, not the raw body, is the tool result in the next request, and the command runs
/// once. Claude Code documents the field for every tool since 2.1.121; a new pin is qualified again.
pub const CLAUDE_QUALIFIED: &[&str] = &["2.1.311", "2.1.332", "2.1.352"];

fn claude_qualified(version: Option<&str>) -> bool {
    version.and_then(|v| v.split_whitespace().next()).is_some_and(|v| CLAUDE_QUALIFIED.contains(&v))
}

/// Whether this route has a qualified native result adapter.
pub fn result_adapter(c: &super::bindings::ModContext) -> bool {
    c.role == "agent"
        && (matches!(c.harness.as_str(), "opencode" | "opencode-serve")
            || (c.harness == "claude" && claude_qualified(c.harness_version.as_deref())))
}

/// Why a route has no qualified result adapter.
pub fn result_gap(c: &super::bindings::ModContext) -> &'static str {
    if matches!(c.harness.as_str(), "codex" | "codex-app") {
        // Codex 0.165's PostToolUse output takes only additionalContext (updatedMCPToolOutput is
        // refused as unsupported); replacing a result needs decision "block" or continue false.
        "Codex has no neutral post-result replacement: its PostToolUse hook can only block the result or stop with a message"
    } else if c.role != "agent" {
        "The isolated result adapter is unavailable for this role"
    } else if c.harness == "claude" {
        "This Claude Code version has not been qualified for PostToolUse result replacement"
    } else {
        "The isolated result adapter is unavailable for this harness"
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HookInput {
    v: u8,
    run_id: String,
    turn_id: String,
    call_id: String,
    harness: String,
    tool: String,
    command: Value,
    stdout_b64: String,
    stderr_b64: String,
    exit_status: Option<i64>,
    completed: bool,
    interrupted: bool,
    #[serde(default)]
    truncated: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FilterOutput {
    v: u8,
    text: String,
    #[serde(default)]
    preserved: Vec<String>,
}

fn bounded_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 160 && value.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b,b'-'|b'_'|b'.'|b':'))
}

fn capability_hash(token: &[u8]) -> String { format!("{:x}", Sha256::digest(token)) }

fn selected_binding(saved: &Value) -> Result<&str> {
    let rows=saved["plan"]["decisions"].as_array().ok_or_else(|| error("mod_changed","turn has no Mod decisions"))?;
    let mut selected=rows.iter().filter(|row| row["status"]=="selected" && row["delivery"]=="native_result_transform");
    let first=selected.next().and_then(|row|row["binding_id"].as_str()).ok_or_else(|| error("unsupported_mod","turn has no qualified result transformer"))?;
    if selected.next().is_some() { bail!("multiple result transformers are unsupported"); }
    Ok(first)
}

fn private(saved:&Value)->Result<&Value>{ saved.get("transform_private").ok_or_else(||error("unsupported_mod","turn has no result-hook authority")) }

fn current_turn(d:&Daemon, input:&HookInput, token:&[u8])->Result<(Run,Value)> {
    if input.v!=1 || !bounded_id(&input.run_id) || !bounded_id(&input.turn_id) || !bounded_id(&input.call_id) { bail!("invalid result-hook identity"); }
    if !matches!(input.harness.as_str(),"opencode"|"opencode-serve"|"claude") { bail!("unqualified result-hook transport"); }
    let store=d.store.lock().unwrap();
    let run=store.run(&input.run_id)?.ok_or_else(||error("mod_changed","result-hook run no longer exists"))?;
    if run.harness!=input.harness || !matches!(run.status.as_str(),"starting"|"running"|"waiting_for_user") { bail!("result-hook run is not current"); }
    let turn=store.turns(&run.id)?.into_iter().last().filter(|turn|turn.id==input.turn_id && turn.ended_ms.is_none() && turn.status=="running").ok_or_else(||error("mod_changed","result-hook turn is not current"))?;
    let saved=delivery::snapshot(&store,&turn.id)?.ok_or_else(||error("mod_changed","result-hook snapshot is missing"))?;
    let p=private(&saved)?;
    if p["capability_sha256"].as_str()!=Some(capability_hash(token).as_str()) { bail!("result-hook capability was refused"); }
    if p["process_generation"].as_i64()!=Some(run.process_generation) { bail!("result-hook process generation changed"); }
    selected_binding(&saved)?;
    Ok((run,saved))
}

fn decode(value:&str)->Result<Vec<u8>> { let bytes=B64.decode(value)?; if bytes.len()>MAX_STREAM { bail!("tool result exceeds the raw archive bound"); } Ok(bytes) }

fn protected_facts(text:&str)->Vec<String>{
    let mut facts=Vec::new();
    for line in text.lines() {
        let lower=line.to_ascii_lowercase();
        if lower.contains("warning") || lower.contains("failed") || lower.contains("error") || lower.contains("skipped") || lower.contains("test result:") {
            if !line.is_empty() && line.len()<=2048 && !facts.iter().any(|v|v==line) { facts.push(line.to_string()); }
        }
    }
    facts
}

fn cargo_test_command(command: &Value) -> bool {
    let text = command.as_str().or_else(|| command.get("command").and_then(Value::as_str)).or_else(|| command.get("cmd").and_then(Value::as_str));
    let Some(text) = text.map(str::trim) else { return false; };
    (text == "cargo test" || text.starts_with("cargo test "))
        && text.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b' ' | b'\t' | b'-' | b'_' | b'.' | b'/' | b':' | b'='))
}

fn archive(d:&Daemon,input:&HookInput,stdout:&[u8],stderr:&[u8],sha:&str,disposition:&str)->Result<bool>{
    let store=d.store.lock().unwrap();
    let existing:Option<(String,String)>=store.conn.query_row("SELECT raw_sha256,command_json FROM mod_raw_results WHERE turn_id=?1 AND call_id=?2",params![input.turn_id,input.call_id],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
    let command=serde_json::to_string(&input.command)?;
    if let Some((old_hash,old_command))=existing { if old_hash!=sha || old_command!=command { bail!("tool call identity was reused with different evidence"); } return Ok(false); }
    store.conn.execute("INSERT INTO mod_raw_results(run_id,turn_id,call_id,harness,tool,command_json,stdout,stderr,exit_status,completed,interrupted,raw_sha256,disposition,created_ms) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",params![input.run_id,input.turn_id,input.call_id,input.harness,input.tool,command,stdout,stderr,input.exit_status,input.completed,input.interrupted,sha,disposition,now()])?;
    Ok(true)
}

fn disposition(input:&HookInput,stdout:&[u8],stderr:&[u8])->&'static str {
    if input.interrupted || input.truncated || !input.completed { return "incomplete"; }
    if input.exit_status!=Some(0) { return "failed_command"; }
    if input.tool.to_ascii_lowercase()!="bash" { return "unknown_tool"; }
    if stdout.len()+stderr.len()>512*1024 { return "oversize"; }
    if stdout.len()+stderr.len()<MIN_RAW { return "small"; }
    if std::str::from_utf8(stdout).is_err() || std::str::from_utf8(stderr).is_err() { return "binary"; }
    "candidate"
}

pub fn apply(d:&Arc<Daemon>,p:&Value)->Result<Value>{
    let token=B64.decode(p["capability_b64"].as_str().ok_or_else(||anyhow!("missing result-hook capability"))?)?;
    let input:HookInput=serde_json::from_value(p["input"].clone())?;
    let (_run,saved)=current_turn(d,&input,&token)?;
    let stdout=decode(&input.stdout_b64)?; let stderr=decode(&input.stderr_b64)?;
    let mut raw=Vec::with_capacity(stdout.len()+stderr.len()); raw.extend_from_slice(&stdout); raw.extend_from_slice(&stderr);
    let sha=format!("{:x}",Sha256::digest(&raw));
    let why=disposition(&input,&stdout,&stderr);
    let first=archive(d,&input,&stdout,&stderr,&sha,why)?;
    let quote=|value:&str|format!("'{}'",value.replace('\'',"'\\''"));
    let retrieval=[private(&saved)?["overseerd"].as_str().unwrap_or("overseerd"),"mod-original",private(&saved)?["capability_path"].as_str().unwrap_or(""),&input.run_id,&input.turn_id,&input.harness,&input.call_id,"combined",private(&saved)?["socket"].as_str().unwrap_or("")].iter().map(|value|quote(value)).collect::<Vec<_>>().join(" ");
    if !first { return Ok(json!({"applied":false,"bypass":"duplicate","raw_sha256":sha,"retrieval":retrieval})); }
    if why!="candidate" { return Ok(json!({"applied":false,"bypass":why,"raw_sha256":sha,"retrieval":retrieval})); }
    let facts=protected_facts(&String::from_utf8_lossy(&raw));
    let record=json!({"v":1,"call_id":input.call_id,"tool":input.tool,"command":input.command,"stdout_b64":input.stdout_b64,"stderr_b64":input.stderr_b64,"exit_status":input.exit_status,"completed":input.completed,"interrupted":input.interrupted,"truncated":input.truncated,"protected":facts});
    let binding=selected_binding(&saved)?.to_string();
    let origin=references::capture_result_current(d,&input.run_id)?;
    let reference=references::acquire(d,&origin,&binding)?;
    let recipe=references::recipe(&reference);
    let applies = match &recipe {
        ProgramRecipe::RtkCargoTestV1 => cargo_test_command(&input.command),
        // A recipe's step: its one tool, and a command its pattern matches whole.
        ProgramRecipe::Step { tool, command, .. } => input.tool.eq_ignore_ascii_case(tool) && command.as_ref().is_none_or(|pattern| {
            let text = input.command.as_str().or_else(|| input.command.get("command").and_then(Value::as_str)).or_else(|| input.command.get("cmd").and_then(Value::as_str)).map(str::trim).unwrap_or("");
            regex::Regex::new(&format!("^(?:{pattern})$")).is_ok_and(|re| re.is_match(text))
        }),
        ProgramRecipe::StdinFilterV1 => true,
    };
    if !applies {
        references::release_unstarted(d,reference)?;
        d.store.lock().unwrap().conn.execute("UPDATE mod_raw_results SET disposition='unsupported_command' WHERE turn_id=?1 AND call_id=?2",params![input.turn_id,input.call_id])?;
        return Ok(json!({"applied":false,"bypass":"unsupported_command","raw_sha256":sha,"retrieval":retrieval}));
    }
    let cancel=AtomicBool::new(false);
    let raw_mode=matches!(&recipe,ProgramRecipe::RtkCargoTestV1|ProgramRecipe::Step{raw:true,..});
    let program_input=if raw_mode { raw.clone() } else { serde_json::to_vec(&record)? };
    let outcome=references::run(d,reference,&program_input,&cancel)?;
    let bytes=match outcome { references::Outcome::Output(bytes)=>bytes, references::Outcome::Bypass(reason)=>{
        // Said in the daemon log too: a release run's untransformed result left no cause to read.
        crate::log(&format!("mods: result of {} left as it was: the program run ended with {reason}",input.call_id));
        return Ok(json!({"applied":false,"bypass":reason,"raw_sha256":sha,"retrieval":retrieval}))
    } };
    let output:FilterOutput=match raw_mode {
        false=>match serde_json::from_slice(&bytes) { Ok(value)=>value,Err(_)=>return Ok(json!({"applied":false,"bypass":"malformed","raw_sha256":sha,"retrieval":retrieval})) },
        true=>match String::from_utf8(bytes) { Ok(mut text)=>{
            for fact in &facts { if !text.contains(fact) { if !text.ends_with('\n') { text.push('\n'); } text.push_str(fact); text.push('\n'); } }
            FilterOutput{v:1,preserved:facts.clone(),text}
        },Err(_)=>return Ok(json!({"applied":false,"bypass":"malformed","raw_sha256":sha,"retrieval":retrieval})) },
    };
    if output.v!=1 || output.text.is_empty() || output.text.len()>=raw.len() || facts.iter().any(|fact|!output.text.contains(fact)) || output.preserved!=facts {
        return Ok(json!({"applied":false,"bypass":"unsafe_or_larger","raw_sha256":sha,"retrieval":retrieval}));
    }
    let header=format!("[Compressed tool result · original SHA-256 {sha} · retrieve: {retrieval}]\n");
    let marker=format!("{header}{}",output.text);
    // Only the complete UTF-8 payload reaches the model; retrieval provenance is
    // part of its size, not free overhead outside the replacement.
    if marker.len()>=raw.len() {
        return Ok(json!({"applied":false,"bypass":"unsafe_or_larger","raw_sha256":sha,"retrieval":retrieval}));
    }
    d.store.lock().unwrap().conn.execute("UPDATE mod_raw_results SET disposition='transformed',transformed_bytes=?3,retrieval_overhead_bytes=?4 WHERE turn_id=?1 AND call_id=?2",params![input.turn_id,input.call_id,marker.len(),header.len()])?;
    Ok(json!({"applied":true,"replacement":marker,"raw_sha256":sha,"retrieval":retrieval}))
}

pub fn original(d:&Arc<Daemon>,p:&Value)->Result<Value>{
    let token=B64.decode(p["capability_b64"].as_str().ok_or_else(||anyhow!("missing result-hook capability"))?)?;
    let run=p["run_id"].as_str().ok_or_else(||anyhow!("missing run_id"))?;
    let turn=p["turn_id"].as_str().ok_or_else(||anyhow!("missing turn_id"))?;
    let call=p["call_id"].as_str().ok_or_else(||anyhow!("missing call_id"))?;
    let store=d.store.lock().unwrap();
    if !bounded_id(run)||!bounded_id(turn)||!bounded_id(call){bail!("invalid original-result identity")}
    let saved=delivery::snapshot(&store,turn)?.ok_or_else(||error("mod_changed","original-result turn is missing"))?;
    if saved["run_id"].as_str()!=Some(run)||saved["transport"]!=p["harness"]{bail!("original-result scope changed")}
    if private(&saved)?["capability_sha256"].as_str()!=Some(capability_hash(&token).as_str()){bail!("original-result capability was refused")}
    selected_binding(&saved)?;
    let row:Option<(Vec<u8>,Vec<u8>,Option<i64>,String)>=store.conn.query_row("SELECT stdout,stderr,exit_status,raw_sha256 FROM mod_raw_results WHERE run_id=?1 AND turn_id=?2 AND call_id=?3",params![run,turn,call],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional()?;
    let (stdout,stderr,status,sha)=row.ok_or_else(||anyhow!("original result not found"))?;
    Ok(json!({"stdout_b64":B64.encode(stdout),"stderr_b64":B64.encode(stderr),"exit_status":status,"raw_sha256":sha}))
}

pub fn configure(d:&Arc<Daemon>,run:&Run,turn_id:&str,saved:&mut Value)->Result<Option<PathBuf>>{
    if !saved["plan"]["decisions"].as_array().is_some_and(|rows|rows.iter().any(|row|row["status"]=="selected"&&row["delivery"]=="native_result_transform")){return Ok(None)}
    if !matches!(run.harness.as_str(),"opencode"|"opencode-serve"|"claude"){return Err(error("unsupported_mod","result transformer is unavailable for this harness"))}
    let generation=run.process_generation+1;
    let dir=crate::paths::runs_dir().join(&run.id).join("mods").join(turn_id).join(format!("p{generation}"));
    crate::paths::ensure_private_dir(&dir)?;
    let token=uuid::Uuid::new_v4().simple().to_string()+&uuid::Uuid::new_v4().simple().to_string();
    let cap=dir.join("result.cap"); let mut file=OpenOptions::new().create_new(true).write(true).mode(0o600).open(&cap)?; file.write_all(token.as_bytes())?; file.sync_all()?;
    let exe=std::env::current_exe()?;
    let socket=crate::paths::socket_path();
    if run.harness=="claude" {
        // A run-local PostToolUse hook for Bash, passed with --settings (AC-272): Claude Code runs it
        // after the command and sends its updatedToolOutput, not the raw output, to the model.
        let command=[exe.display().to_string(),"mod-result-hook".into(),cap.display().to_string(),run.id.clone(),turn_id.to_string(),run.harness.clone(),"claude".into(),socket.display().to_string()]
            .iter().map(|value|format!("'{}'",value.replace('\'',"'\\''"))).collect::<Vec<_>>().join(" ");
        let settings=dir.join("claude-settings.json");
        let body=json!({"hooks":{"PostToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":command,"timeout":120}]}]}});
        let mut file=OpenOptions::new().create_new(true).write(true).mode(0o600).open(&settings)?; file.write_all(serde_json::to_string_pretty(&body)?.as_bytes())?; file.sync_all()?;
        saved["transform_private"]=json!({"capability_sha256":capability_hash(token.as_bytes()),"capability_path":cap,"overseerd":exe,"socket":socket,"process_generation":generation,"claude_settings":settings});
        saved["transform"]=json!({"transport":run.harness,"state":"prepared","original_retrieval":"run_scoped","codex":"unavailable"});
        d.store.lock().unwrap().conn.execute("UPDATE turn_mods SET content=?2 WHERE turn_id=?1",params![turn_id,saved.to_string()])?;
        return Ok(Some(dir));
    }
    let plugin=dir.join("opencode-plugin.mjs");
    let js=format!(r#"import {{ spawnSync }} from 'node:child_process';
export const OverseerResultTransform = async () => {{
  const calls = new Map();
  return {{
    'tool.execute.before': async (input, output) => calls.set(input.callID, output.args || {{}}),
    'tool.execute.after': async (input, output) => {{
      const exit = Number.isInteger(output.metadata?.exit) ? output.metadata.exit : null;
      const truncated = output.metadata?.truncated === true;
      const interrupted = exit === null || output.metadata?.interrupted === true || output.metadata?.aborted === true;
      const body = {{v:1,run_id:{run},turn_id:{turn},call_id:input.callID,harness:{harness},tool:input.tool,command:calls.get(input.callID)||{{}},stdout_b64:Buffer.from(output.output||'', 'utf8').toString('base64'),stderr_b64:'',exit_status:exit,completed:exit!==null&&!interrupted&&!truncated,interrupted,truncated}};
      calls.delete(input.callID);
      const child=spawnSync({exe},['mod-result-hook',{cap},{run},{turn},{harness},'opencode',{socket}],{{input:JSON.stringify(body),encoding:'utf8',maxBuffer:3*1024*1024}});
      if(child.status===0){{ const result=JSON.parse(child.stdout); if(result.applied===true) output.output=result.replacement; }}
      else output.metadata.overseerHookError=(child.stderr||'result hook failed').slice(0,512);
    }}
  }};
}};
"#,run=serde_json::to_string(&run.id)?,turn=serde_json::to_string(turn_id)?,harness=serde_json::to_string(&run.harness)?,exe=serde_json::to_string(&exe.display().to_string())?,cap=serde_json::to_string(&cap.display().to_string())?,socket=serde_json::to_string(&socket.display().to_string())?);
    let mut plugin_file=OpenOptions::new().create_new(true).write(true).mode(0o600).open(&plugin)?; plugin_file.write_all(js.as_bytes())?; plugin_file.sync_all()?;
    saved["transform_private"]=json!({"capability_sha256":capability_hash(token.as_bytes()),"capability_path":cap,"overseerd":exe,"socket":socket,"process_generation":generation,"opencode_plugin":format!("file://{}",plugin.display())});
    saved["transform"]=json!({"transport":run.harness,"state":"prepared","original_retrieval":"run_scoped","codex":"unavailable"});
    d.store.lock().unwrap().conn.execute("UPDATE turn_mods SET content=?2 WHERE turn_id=?1",params![turn_id,saved.to_string()])?;
    Ok(Some(dir))
}

fn rpc(socket:&Path,method:&str,params:Value)->Result<Value>{
    let mut stream=std::os::unix::net::UnixStream::connect(socket)?;
    let request=json!({"id":"mod-result-hook","method":method,"params":params});
    stream.write_all(format!("{request}\n").as_bytes())?;
    let mut line=String::new(); BufReader::new(stream).read_line(&mut line)?;
    let reply:Value=serde_json::from_str(&line)?;
    if !reply["error"].is_null(){bail!("{}",reply["error"]["message"].as_str().unwrap_or("result hook failed"));}
    Ok(reply["result"].clone())
}

pub fn hook_main(args:&[String])->Result<()> {
    if args.len()!=7 { bail!("usage: mod-result-hook <capability-file> <run> <turn> <harness> <opencode> <socket>"); }
    let cap=std::fs::read(&args[1])?; if cap.len()!=64 { bail!("invalid result-hook capability"); }
    let mut bytes=Vec::new(); std::io::stdin().take((MAX_STREAM*2+65536) as u64).read_to_end(&mut bytes)?;
    match args[5].as_str() {
        "opencode" => {
            let input:Value=serde_json::from_slice(&bytes)?;
            let result=rpc(Path::new(&args[6]),"mods.transform",json!({"capability_b64":B64.encode(cap),"input":input}))?;
            println!("{result}");
        }
        "claude" => {
            let hook:Value=serde_json::from_slice(&bytes)?;
            let Some(input)=claude_input(&hook,&args[2],&args[3],&args[4]) else { return Ok(()) };
            let result=rpc(Path::new(&args[6]),"mods.transform",json!({"capability_b64":B64.encode(cap),"input":input}))?;
            if let Some(out)=claude_output(&hook,&result) { println!("{out}"); }
        }
        _ => bail!("unqualified result-hook transport"),
    }
    Ok(())
}

/// Claude Code's PostToolUse input as the shared hook record: typed fields only. Claude Code runs
/// PostToolUse for a command that succeeded (a failing one is PostToolUseFailure), so its exit
/// status is 0, unless the result carries returnCodeInterpretation (a non-zero code read as not an
/// error), which leaves it unknown. Output moved to a file, an image or a background command is
/// not a complete result. None: not a Bash PostToolUse call, so the hook leaves it alone.
fn claude_input(hook:&Value,run:&str,turn:&str,harness:&str)->Option<Value>{
    if hook["hook_event_name"]!="PostToolUse" || hook["tool_name"]!="Bash" { return None; }
    let response=&hook["tool_response"];
    let stdout=response["stdout"].as_str()?; let stderr=response["stderr"].as_str().unwrap_or("");
    let interrupted=response["interrupted"].as_bool().unwrap_or(true);
    let truncated=response.get("persistedOutputPath").is_some_and(|v|!v.is_null()) || response["isImage"]==true;
    let background=response.get("backgroundTaskId").is_some_and(|v|!v.is_null());
    let exit_status=if response.get("returnCodeInterpretation").is_some_and(|v|!v.is_null()) { None } else { Some(0) };
    Some(json!({"v":1,"run_id":run,"turn_id":turn,"call_id":hook["tool_use_id"],"harness":harness,"tool":"bash",
        "command":{"command":hook["tool_input"]["command"]},"stdout_b64":B64.encode(stdout),"stderr_b64":B64.encode(stderr),
        "exit_status":exit_status,"completed":!interrupted && !background && exit_status.is_some(),"interrupted":interrupted,"truncated":truncated}))
}

/// The hook's answer when the daemon replaced the result: Claude Code's own Bash result with the
/// replacement as its output, so it matches the tool's output shape.
fn claude_output(hook:&Value,result:&Value)->Option<Value>{
    if result["applied"]!=true { return None; }
    let mut output=hook["tool_response"].clone();
    output["stdout"]=result["replacement"].clone(); output["stderr"]=json!("");
    Some(json!({"hookSpecificOutput":{"hookEventName":"PostToolUse","updatedToolOutput":output}}))
}

/// The one `--settings` a Claude Code launch with a result transformer gets (AC-272): the run's
/// PostToolUse hook, merged with what other `--settings` arguments (a Mod's) set, since Claude Code
/// reads only the last. Another PostToolUse hook in what the launch reads (those arguments, the
/// workspace's project and local settings, the account's user settings) would rewrite the same
/// output, so the transformer is left out: a required binding refuses the launch, an optional one
/// runs without it and the returned reason says why (never both hooks claiming one result).
pub fn claude_settings(saved:&Value,args:&mut Vec<String>,workspace:&Path,config_dir:Option<&Path>)->Result<Option<String>>{
    let Some(ours)=saved["transform_private"]["claude_settings"].as_str() else { return Ok(None) };
    let ours=PathBuf::from(ours);
    let has_post=|value:&Value|value["hooks"]["PostToolUse"].as_array().is_some_and(|rows|!rows.is_empty());
    let sources=args.iter().position(|a|a=="--setting-sources").and_then(|i|args.get(i+1)).cloned()
        .or_else(||args.iter().find_map(|a|a.strip_prefix("--setting-sources=").map(str::to_string)));
    let reads=|source:&str|sources.as_deref().is_none_or(|list|list.split(',').any(|s|s.trim()==source));
    let mut files=Vec::new();
    if reads("project") { files.push((workspace.join(".claude/settings.json"),"the workspace's own Claude Code PostToolUse hook (.claude/settings.json)")); }
    if reads("local") { files.push((workspace.join(".claude/settings.local.json"),"the workspace's own Claude Code PostToolUse hook (.claude/settings.local.json)")); }
    if let Some(dir)=config_dir.filter(|_|reads("user")) { files.push((dir.join("settings.json"),"the account's own Claude Code PostToolUse hook (its settings.json)")); }
    let mut conflict=None;
    for (path,what) in files {
        if let Ok(text)=std::fs::read_to_string(&path) {
            if serde_json::from_str::<Value>(&text).is_ok_and(|value|has_post(&value)) { conflict=Some(format!("result transformation conflicts with {what}")); break; }
        }
    }
    // The other --settings values, in order, and the arguments without them.
    let mut others=Vec::new();
    let mut kept=Vec::with_capacity(args.len());
    let mut i=0;
    while i<args.len() {
        let value=if args[i]=="--settings" { i+=1; args.get(i).cloned() } else { args[i].strip_prefix("--settings=").map(str::to_string) };
        match value {
            Some(value) => {
                let text=if value.trim_start().starts_with('{') { value } else { std::fs::read_to_string(&value)? };
                let other:Value=serde_json::from_str(&text)?;
                if conflict.is_none() && has_post(&other) { conflict=Some("result transformation conflicts with another Claude Code PostToolUse hook".into()); }
                others.push(other);
            }
            None => kept.push(args[i].clone()),
        }
        i+=1;
    }
    if let Some(reason)=conflict {
        let required=saved["plan"]["decisions"].as_array().is_some_and(|rows|rows.iter().any(|row|row["status"]=="selected"&&row["delivery"]=="native_result_transform"&&row["required"]==true));
        if required { bail!("{reason}"); }
        return Ok(Some(reason));
    }
    if others.is_empty() {
        kept.extend(["--settings".into(),ours.display().to_string()]);
    } else {
        let mut merged=json!({});
        for other in others { merge_settings(&mut merged,other); }
        merge_settings(&mut merged,serde_json::from_slice(&std::fs::read(&ours)?)?);
        let path=ours.with_file_name("claude-settings-merged.json");
        let mut file=OpenOptions::new().create(true).truncate(true).write(true).mode(0o600).open(&path)?;
        file.write_all(serde_json::to_string_pretty(&merged)?.as_bytes())?; file.sync_all()?;
        kept.extend(["--settings".into(),path.display().to_string()]);
    }
    *args=kept;
    Ok(None)
}

/// An optional result transformer that sat out a launch: the turn's snapshot says so and why.
pub fn record_left_out(d:&Daemon,turn_id:&str,saved:&Value,reason:&str)->Result<()>{
    let mut saved=saved.clone();
    saved["transform"]["state"]=json!("left_out");
    saved["transform"]["reason"]=json!(reason);
    d.store.lock().unwrap().conn.execute("UPDATE turn_mods SET content=?2 WHERE turn_id=?1",params![turn_id,saved.to_string()])?;
    crate::log(&format!("mods: the result transformer sat out turn {turn_id}: {reason}"));
    Ok(())
}

/// Later settings win key by key, except `hooks`, whose events are joined.
fn merge_settings(into:&mut Value,from:Value){
    let Value::Object(from)=from else { return };
    for (key,value) in from {
        if key=="hooks" {
            if let Value::Object(events)=value {
                for (event,rows) in events {
                    let slot=&mut into["hooks"][&event];
                    if !slot.is_array() { *slot=json!([]); }
                    if let (Some(slot),Value::Array(rows))=(slot.as_array_mut(),rows) { slot.extend(rows); }
                }
            }
        } else {
            into[&key]=value;
        }
    }
}

pub fn original_main(args:&[String])->Result<()> {
    if args.len()!=8 { bail!("usage: mod-original <capability-file> <run> <turn> <harness> <call> <stdout|stderr|combined|json> <socket>"); }
    let cap=std::fs::read(&args[1])?;
    let result=rpc(Path::new(&args[7]),"mods.original",json!({"capability_b64":B64.encode(cap),"run_id":args[2],"turn_id":args[3],"harness":args[4],"call_id":args[5]}))?;
    let stdout=B64.decode(result["stdout_b64"].as_str().unwrap_or(""))?; let stderr=B64.decode(result["stderr_b64"].as_str().unwrap_or(""))?;
    match args[6].as_str(){"stdout"=>std::io::stdout().write_all(&stdout)?,"stderr"=>std::io::stdout().write_all(&stderr)?,"combined"=>{std::io::stdout().write_all(&stdout)?;std::io::stdout().write_all(&stderr)?},"json"=>println!("{result}"),_=>bail!("unknown original-result stream")};
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mods_claude_settings_are_merged_into_the_one_settings_file_and_a_second_output_hook_is_refused() {
        let t = tempfile::tempdir().unwrap();
        let ours = t.path().join("claude-settings.json");
        std::fs::write(&ours, r#"{"hooks":{"PostToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"ours"}]}]}}"#).unwrap();
        let theirs = t.path().join("theirs.json");
        std::fs::write(&theirs, r#"{"includeCoAuthoredBy":false,"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"theirs"}]}]}}"#).unwrap();
        let saved = json!({"transform_private": {"claude_settings": ours}});
        let workspace = t.path().join("ws");
        std::fs::create_dir_all(&workspace).unwrap();
        // No other settings: ours alone.
        let mut args = vec!["-p".to_string()];
        assert!(claude_settings(&saved, &mut args, &workspace, None).unwrap().is_none());
        assert_eq!(args, ["-p".to_string(), "--settings".into(), ours.display().to_string()]);
        // A Mod's --settings (file or inline JSON) is merged: one --settings, both hooks kept.
        let mut args = vec!["-p".to_string(), "--settings".into(), theirs.display().to_string(), "--model".into(), "m".into(), r#"--settings={"env":{"A":"1"}}"#.into()];
        claude_settings(&saved, &mut args, &workspace, None).unwrap();
        assert_eq!(args.iter().filter(|a| *a == "--settings").count(), 1, "{args:?}");
        assert!(args.windows(2).any(|w| w == ["--model", "m"]));
        let at = args.iter().position(|a| a == "--settings").unwrap();
        let merged: Value = serde_json::from_str(&std::fs::read_to_string(&args[at + 1]).unwrap()).unwrap();
        assert_eq!(merged["includeCoAuthoredBy"], false);
        assert_eq!(merged["env"]["A"], "1");
        assert_eq!(merged["hooks"]["PreToolUse"][0]["hooks"][0]["command"], "theirs");
        assert_eq!(merged["hooks"]["PostToolUse"][0]["hooks"][0]["command"], "ours");
        // Another PostToolUse hook would rewrite the same output: refused, in a Mod's settings
        // or in the workspace's own.
        std::fs::write(&theirs, r#"{"hooks":{"PostToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"theirs"}]}]}}"#).unwrap();
        let mut args = vec!["--settings".to_string(), theirs.display().to_string()];
        // An optional binding sits out (the arguments untouched, the reason returned); a required one
        // refuses the launch.
        let before = args.clone();
        assert!(claude_settings(&saved, &mut args, &workspace, None).unwrap().unwrap().contains("another Claude Code PostToolUse hook"));
        assert_eq!(args, before);
        let required = json!({"transform_private": {"claude_settings": ours}, "plan": {"decisions": [{"status": "selected", "delivery": "native_result_transform", "required": true}]}});
        assert!(claude_settings(&required, &mut args, &workspace, None).unwrap_err().to_string().contains("another Claude Code PostToolUse hook"));
        std::fs::create_dir_all(workspace.join(".claude")).unwrap();
        std::fs::write(workspace.join(".claude/settings.local.json"), r#"{"hooks":{"PostToolUse":[{"hooks":[]}]}}"#).unwrap();
        let mut args = vec!["-p".to_string()];
        assert!(claude_settings(&saved, &mut args, &workspace, None).unwrap().unwrap().contains("workspace's own Claude Code PostToolUse hook"));
        // The account's user settings count too, unless --setting-sources leaves them out.
        std::fs::remove_file(workspace.join(".claude/settings.local.json")).unwrap();
        let account = t.path().join("account");
        std::fs::create_dir_all(&account).unwrap();
        std::fs::write(account.join("settings.json"), r#"{"hooks":{"PostToolUse":[{"matcher":"Bash","hooks":[]}]}}"#).unwrap();
        let mut args = vec!["-p".to_string()];
        assert!(claude_settings(&saved, &mut args, &workspace, Some(&account)).unwrap().unwrap().contains("account's own"));
        let mut args = vec!["--setting-sources".to_string(), "project,local".into()];
        claude_settings(&saved, &mut args, &workspace, Some(&account)).unwrap();
        assert!(args.contains(&"--settings".to_string()));
        // Without a result transformer, nothing changes.
        let mut args = vec!["--settings".to_string(), theirs.display().to_string()];
        claude_settings(&json!({}), &mut args, &workspace, None).unwrap();
        assert_eq!(args.len(), 2);
    }

    #[test]
    fn claude_post_tool_use_input_maps_to_typed_fields_and_only_a_complete_bash_success_is_a_candidate() {
        let hook = |response: Value| json!({"hook_event_name":"PostToolUse","tool_name":"Bash","tool_use_id":"toolu_1","tool_input":{"command":"cargo test"},"tool_response":response});
        let ok = claude_input(&hook(json!({"stdout":"out","stderr":"err","interrupted":false,"isImage":false})), "r", "t", "claude").unwrap();
        assert_eq!((ok["exit_status"].as_i64(), ok["completed"].as_bool(), ok["truncated"].as_bool()), (Some(0), Some(true), Some(false)));
        assert_eq!(ok["command"]["command"], "cargo test");
        assert_eq!(ok["call_id"], "toolu_1");
        assert_eq!(B64.decode(ok["stdout_b64"].as_str().unwrap()).unwrap(), b"out");
        // A non-zero code Claude Code reads as not an error: the exit status is unknown.
        let special = claude_input(&hook(json!({"stdout":"","stderr":"","interrupted":false,"returnCodeInterpretation":"No matches found"})), "r", "t", "claude").unwrap();
        assert!(special["exit_status"].is_null() && special["completed"] == false);
        // Interrupted, persisted to a file, an image or in the background: not a complete result.
        assert_eq!(claude_input(&hook(json!({"stdout":"","stderr":"","interrupted":true})), "r", "t", "claude").unwrap()["interrupted"], true);
        assert_eq!(claude_input(&hook(json!({"stdout":"","stderr":"","interrupted":false,"persistedOutputPath":"/x"})), "r", "t", "claude").unwrap()["truncated"], true);
        assert_eq!(claude_input(&hook(json!({"stdout":"","stderr":"","interrupted":false,"isImage":true})), "r", "t", "claude").unwrap()["truncated"], true);
        assert_eq!(claude_input(&hook(json!({"stdout":"","stderr":"","interrupted":false,"backgroundTaskId":"b1"})), "r", "t", "claude").unwrap()["completed"], false);
        // Not Bash, or not PostToolUse: left alone.
        let mut read = hook(json!({"stdout":""})); read["tool_name"] = json!("Read");
        assert!(claude_input(&read, "r", "t", "claude").is_none());
        let mut failure = hook(json!({"stdout":""})); failure["hook_event_name"] = json!("PostToolUseFailure");
        assert!(claude_input(&failure, "r", "t", "claude").is_none());
        // The answer keeps Claude Code's own result shape with the replacement as its output.
        let answer = claude_output(&hook(json!({"stdout":"raw","stderr":"e","interrupted":false,"isImage":false})), &json!({"applied":true,"replacement":"short"})).unwrap();
        assert_eq!(answer["hookSpecificOutput"]["hookEventName"], "PostToolUse");
        assert_eq!(answer["hookSpecificOutput"]["updatedToolOutput"], json!({"stdout":"short","stderr":"","interrupted":false,"isImage":false}));
        assert!(claude_output(&hook(json!({"stdout":"raw"})), &json!({"applied":false,"bypass":"small"})).is_none());
    }
}
