//! A real usage-limit reply, kept for the fixture checks (fixtures/recorded-accounts/README.md).
//!
//! A real limit cannot be reached cheaply, so the fixtures' `limit.jsonl` files are the shapes read
//! from each harness's source. When a turn in normal use ends on a usage limit, the daemon saves
//! what the harness printed in that turn, scrubbed by the same rules as
//! `fixtures/recorded-accounts/record.py` (emails, tokens, ids, UUIDs, timestamps, paths and ray
//! ids replaced; reset times kept as offsets), under `<data dir>/limit-replies/`, so the fixtures
//! can be checked against a real one later. It stays on this Mac, keeps the last few only, and
//! `OVERSEER_LIMIT_CAPTURE=0` turns it off.
//!
//! The limit log (`<data dir>/limit-log.jsonl`, the Continuity setting `limitLog`, on by default)
//! keeps one JSON line for each real usage limit, then a line for what Overseer decided and one for
//! how the next turn went, joined by the limit's `id` (`<run>/<turn>`). It holds the account's
//! name, the harness, the run, the tool's typed limit fields scrubbed like the replies, the
//! decision and its reason, and whether the next turn on the new account succeeded and how long
//! after the limit; never a token or a prompt. It stays on this Mac; `overseerd ctl limits.log`
//! summarises it.

use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

/// How many saved replies are kept; older ones are removed.
const KEEP: usize = 20;
/// The most of a turn's output that is saved.
const MAX_BYTES: usize = 256 * 1024;

/// Claude Code's init lists what this machine has installed; only the harness's own facts stay.
const INIT_KEEP: [&str; 11] = ["type", "subtype", "cwd", "session_id", "tools", "model", "permissionMode", "apiKeySource", "claude_code_version", "output_style", "uuid"];

fn re(cell: &'static OnceLock<regex::Regex>, pattern: &str) -> &'static regex::Regex {
    cell.get_or_init(|| regex::Regex::new(pattern).unwrap())
}

/// record.py's `scrub_text`.
pub fn scrub_text(s: &str, name: &str) -> String {
    static EMAIL: OnceLock<regex::Regex> = OnceLock::new();
    static RAY: OnceLock<regex::Regex> = OnceLock::new();
    static REQ: OnceLock<regex::Regex> = OnceLock::new();
    static PATH: OnceLock<regex::Regex> = OnceLock::new();
    static UUID: OnceLock<regex::Regex> = OnceLock::new();
    let s = re(&EMAIL, r"[\w.+-]+@[\w-]+(\.[\w-]+)+").replace_all(s, format!("{name}@example.invalid").as_str()).into_owned();
    let s = re(&RAY, r"(cf-ray: )[0-9a-f]+(-\w+)?").replace_all(&s, "${1}redacted").into_owned();
    let s = re(&REQ, r"\b(req|msg|toolu|request)_[A-Za-z0-9]+").replace_all(&s, "${1}_redacted").into_owned();
    let s = re(&PATH, r#"(/private/tmp|/tmp|/Users|/var/folders)[^"\s,)]*"#).replace_all(&s, "{{CWD}}").into_owned();
    re(&UUID, r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}").replace_all(&s, "00000000-0000-4000-8000-000000000000").into_owned()
}

/// record.py's `scrub`: one harness line, with `now_s` the time it was printed.
pub fn scrub(v: &Value, name: &str, now_s: i64) -> Value {
    match v {
        Value::Object(o) => {
            let init = o.get("type").and_then(Value::as_str) == Some("system") && o.get("subtype").and_then(Value::as_str) == Some("init");
            let mut out = Map::new();
            for (k, x) in o {
                if init && !INIT_KEEP.contains(&k.as_str()) {
                    continue;
                }
                let y = match k.as_str() {
                    "session_id" | "thread_id" | "threadId" => Value::String("{{SESSION}}".into()),
                    "cwd" | "original_cwd" => Value::String("{{CWD}}".into()),
                    "timestamp" => Value::String("2026-01-01T00:00:00.000Z".into()),
                    "resetsAt" if x.is_number() => Value::String(format!("{{{{RESET:+{}}}}}", x.as_f64().unwrap_or(0.0) as i64 - now_s)),
                    "uuid" | "request_id" | "id" if x.is_string() => {
                        let t = x.as_str().unwrap_or_default();
                        Value::String(if t.starts_with("item_") { scrub_text(t, name) } else { format!("redacted-{k}") })
                    }
                    _ => scrub(x, name, now_s),
                };
                out.insert(k.clone(), y);
            }
            Value::Object(out)
        }
        Value::Array(a) => Value::Array(a.iter().map(|x| scrub(x, name, now_s)).collect()),
        Value::String(s) => Value::String(scrub_text(s, name)),
        other => other.clone(),
    }
}

/// The lines of the turn that ended last, scrubbed: from the last turn start a harness prints
/// (Claude Code's init, Codex's `thread.started` or `turn/started`). `lines` are the run's raw
/// output records (`{"t": ms, "s": "o"|"e"|"i", "d": text}`); only what the harness printed on
/// stdout is kept, never Overseer's own lines or the harness's stderr.
pub fn last_turn(lines: &[Value]) -> Vec<String> {
    let mut out: Vec<(i64, Value)> = Vec::new();
    for l in lines {
        let Some(d) = l["d"].as_str() else { continue };
        if l["s"].as_str() != Some("o") || d.starts_with('[') {
            continue;
        }
        for one in d.lines() {
            if let Ok(j) = serde_json::from_str::<Value>(one) {
                let starts = (j["type"] == "system" && j["subtype"] == "init") || j["type"] == "thread.started" || j["method"] == "turn/started" || j["event"] == "init";
                if starts {
                    out.clear();
                }
                out.push((l["t"].as_i64().unwrap_or(0), j));
            }
        }
    }
    out.into_iter().map(|(t, j)| serde_json::to_string(&scrub(&j, "account", t.div_euclid(1000))).unwrap_or_default()).collect()
}

/// Whether capture is on (it is, unless `OVERSEER_LIMIT_CAPTURE=0`).
pub fn enabled() -> bool {
    std::env::var("OVERSEER_LIMIT_CAPTURE").map(|v| v != "0").unwrap_or(true)
}

/// Saves a usage-limit turn's scrubbed lines under `dir` (`<harness>-<ms>.jsonl`), keeping the
/// last `KEEP`. Returns the file written.
pub fn save_in(dir: &Path, harness: &str, lines: &[String], now_ms: i64) -> std::io::Result<Option<PathBuf>> {
    if lines.is_empty() {
        return Ok(None);
    }
    std::fs::create_dir_all(dir)?;
    let mut text = String::new();
    for l in lines {
        if text.len() + l.len() + 1 > MAX_BYTES {
            break;
        }
        text.push_str(l);
        text.push('\n');
    }
    let safe: String = harness.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    let file = dir.join(format!("{safe}-{now_ms}.jsonl"));
    std::fs::write(&file, text)?;
    let mut all: Vec<PathBuf> = std::fs::read_dir(dir)?.filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|x| x == "jsonl")).collect();
    all.sort_by_key(|p| std::fs::metadata(p).and_then(|m| m.modified()).ok());
    while all.len() > KEEP {
        let _ = std::fs::remove_file(all.remove(0));
    }
    Ok(Some(file))
}

/// Where the replies are kept.
pub fn dir() -> PathBuf {
    crate::paths::data_dir().join("limit-replies")
}

// ------------------------------------------------------------------ the limit log

/// The typed keys tools report a usage limit in, and nothing else of their lines: Claude Code
/// 2.1.311's `rate_limit_event` (`rate_limit_info`) and its error frame's and result's `error`,
/// `api_error`, `api_error_status`, `terminal_reason` and `is_error`; the Codex app server's
/// `codexErrorInfo`, `retryAfterMs`, `willRetry` and `account/rateLimits/updated`'s `rateLimits`;
/// Codex's `rate_limits`. A message's words are never kept.
const LIMIT_KEYS: [&str; 11] = ["rate_limit_info", "rate_limits", "rateLimits", "codexErrorInfo", "retryAfterMs", "willRetry",
    "api_error", "api_error_status", "terminal_reason", "is_error", "error"];
/// What names a kept record: its type, subtype or method.
const NAME_KEYS: [&str; 3] = ["type", "subtype", "method"];
/// The most typed records one limit keeps (the last ones of its turn).
const LIMIT_RECORDS: usize = 8;
/// The log's size before it is turned over (one older file is kept).
const LOG_MAX: u64 = 1024 * 1024;

/// One line's typed limit fields (`LIMIT_KEYS`, with the keys that name the record), or `None`
/// when it has none. An `error` that is an object is followed for its typed keys only.
pub fn typed_limit(v: &Value) -> Option<Value> {
    let o = v.as_object()?;
    let mut kept = Map::new();
    for (k, x) in o {
        if LIMIT_KEYS.contains(&k.as_str()) && !(k == "error" && x.is_object()) {
            kept.insert(k.clone(), x.clone());
        } else if x.is_object() && !NAME_KEYS.contains(&k.as_str()) {
            if let Some(inner) = typed_limit(x) {
                kept.insert(k.clone(), inner);
            }
        }
    }
    if kept.is_empty() {
        return None;
    }
    for k in NAME_KEYS {
        if let Some(x) = o.get(k).filter(|x| x.is_string()) {
            kept.insert(k.to_string(), x.clone());
        }
    }
    Some(Value::Object(kept))
}

/// The typed limit fields of a limit turn's scrubbed lines (`last_turn`), the last few.
pub fn limit_fields(lines: &[String]) -> Vec<Value> {
    let all: Vec<Value> = lines.iter().filter_map(|l| serde_json::from_str::<Value>(l).ok()).filter_map(|v| typed_limit(&v)).collect();
    all[all.len().saturating_sub(LIMIT_RECORDS)..].to_vec()
}

/// Where the limit log is kept.
pub fn log_path() -> PathBuf {
    crate::paths::data_dir().join("limit-log.jsonl")
}

/// A limit the log follows: its id and when it happened.
#[derive(Clone, Debug, PartialEq)]
struct Open {
    id: String,
    ms: i64,
    waiting_said: bool,
}

/// The limits without a final decision yet (by the run that hit them), and the runs whose next
/// turn is the outcome of one (by that run). Read back from the log after a restart.
#[derive(Default)]
struct Follow {
    loaded: Option<PathBuf>,
    open: HashMap<String, Open>,
    watch: HashMap<String, Open>,
}

static FOLLOW: Mutex<Option<Follow>> = Mutex::new(None);

fn records(path: &Path) -> Vec<Value> {
    let older = path.with_extension("1.jsonl");
    [older.as_path(), path].iter().flat_map(|p| std::fs::read_to_string(p).unwrap_or_default().lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok()).collect::<Vec<_>>()).collect()
}

fn replay(path: &Path) -> Follow {
    let mut f = Follow { loaded: Some(path.to_path_buf()), ..Default::default() };
    for r in records(path) {
        let (Some(id), Some(run)) = (r["id"].as_str(), r["run"].as_str()) else { continue };
        let ms = r["ms"].as_i64().unwrap_or(0);
        match r["kind"].as_str() {
            Some("limit") => { f.open.insert(run.to_string(), Open { id: id.into(), ms, waiting_said: false }); }
            Some("decision") if r["final"] == true => {
                if let (Some(open), Some(next)) = (f.open.remove(run), r["next_run"].as_str()) {
                    f.watch.insert(next.to_string(), open);
                }
            }
            Some("decision") => {
                if let Some(open) = f.open.get_mut(run) {
                    open.waiting_said = true;
                }
            }
            Some("outcome") => { f.watch.remove(run); }
            _ => {}
        }
    }
    f
}

fn on() -> bool {
    crate::continuity::settings().limit_log
}

/// Forgets an account in the limit log: the limits it hit go, with their decisions, outcomes and
/// kept replies, and other limits' lines lose what they said about it.
pub fn forget_account(ids: &[String], words: &[String]) {
    forget_account_in(&log_path(), &dir(), ids, words);
}

pub fn forget_account_in(path: &Path, replies: &Path, ids: &[String], words: &[String]) {
    let mut follow = FOLLOW.lock().unwrap_or_else(|e| e.into_inner());
    let its_limits: Vec<Value> = records(path).into_iter()
        .filter(|r| r["kind"] == "limit" && r["profile"].as_str().is_some_and(|p| ids.iter().any(|id| id == p)))
        .collect();
    let gone: std::collections::HashSet<&str> = its_limits.iter().filter_map(|r| r["id"].as_str()).collect();

    for reply in its_limits.iter().filter_map(|r| r["reply"].as_str()) {
        let _ = std::fs::remove_file(replies.join(reply));
    }
    for file in [path.with_extension("1.jsonl"), path.to_path_buf()] {
        let Ok(text) = std::fs::read_to_string(&file) else { continue };
        let kept: Vec<String> = text.lines().filter_map(|line| without_account(line, &gone, ids, words)).collect();
        let body = if kept.is_empty() { String::new() } else { kept.join("\n") + "\n" };
        if let Err(e) = std::fs::write(&file, body) {
            crate::log(&format!("limit log: could not rewrite {}: {e}", file.display()));
        }
    }
    *follow = None;
}

/// One log line without the account, or `None` when the line is one of its limits.
fn without_account(line: &str, gone: &std::collections::HashSet<&str>, ids: &[String], words: &[String]) -> Option<String> {
    let Ok(mut record) = serde_json::from_str::<Value>(line) else { return Some(line.to_string()) };
    if record["id"].as_str().is_some_and(|id| gone.contains(id)) {
        return None;
    }
    crate::account_forget::drop_account(&mut record, ids);
    let text = record.to_string();
    Some(words.iter().fold(text, |text, word| text.replace(word, crate::account_forget::REMOVED_WORDS)))
}

fn append(path: &Path, record: &Value) {
    use std::io::Write;
    let write = || -> std::io::Result<()> {
        if std::fs::metadata(path).map(|m| m.len()).unwrap_or(0) > LOG_MAX {
            std::fs::rename(path, path.with_extension("1.jsonl"))?;
        }
        let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
        }
        file.write_all(format!("{record}\n").as_bytes())
    };
    if let Err(e) = write() {
        crate::log(&format!("limit log: could not append to {}: {e}", path.display()));
    }
}

fn with_follow<R>(path: &Path, f: impl FnOnce(&mut Follow) -> R) -> R {
    let mut guard = FOLLOW.lock().unwrap_or_else(|e| e.into_inner());
    if guard.as_ref().and_then(|g| g.loaded.as_deref()) != Some(path) {
        *guard = Some(replay(path));
    }
    f(guard.as_mut().expect("loaded above"))
}

/// What a limit line says about the run that hit it.
pub struct LimitSeen<'a> {
    pub run: &'a str,
    pub turn: &'a str,
    pub task: &'a str,
    pub harness: &'a str,
    pub profile: Option<&'a str>,
    pub account: Option<String>,
    pub model: Option<&'a str>,
    pub resets_ms: Option<i64>,
    pub fields: Vec<Value>,
    pub reply: Option<&'a Path>,
}

/// A real usage limit: its line, and the limit is followed until Overseer decides.
pub fn log_limit_in(path: &Path, seen: &LimitSeen, now_ms: i64) {
    let id = format!("{}/{}", seen.run, seen.turn);
    with_follow(path, |f| {
        append(path, &json!({"v": 1, "kind": "limit", "id": id, "ms": now_ms, "run": seen.run, "task": seen.task, "harness": seen.harness,
            "profile": seen.profile, "account": seen.account, "model": seen.model, "resets_ms": seen.resets_ms, "fields": seen.fields,
            "reply": seen.reply.and_then(|p| p.file_name()).map(|n| n.to_string_lossy().into_owned())}));
        f.open.insert(seen.run.to_string(), Open { id, ms: now_ms, waiting_said: false });
    });
}

/// The limit `run` just hit, from the scrubbed lines of its turn and the reply file kept for it.
pub fn record_limit(d: &crate::daemon::Daemon, run: &crate::store::Run, lines: &[String], reply: Option<&Path>, resets_ms: Option<i64>) {
    if !on() {
        return;
    }
    let (turn, account) = {
        let store = d.store.lock().unwrap();
        let turn = store.turns(&run.id).ok().and_then(|mut t| t.pop()).map(|t| t.id).unwrap_or_default();
        (turn, run.profile_id.as_deref().map(|p| crate::account_groups::words_for(&store.conn, p)))
    };
    log_limit_in(&log_path(), &LimitSeen { run: &run.id, turn: &turn, task: &run.task_id, harness: &run.harness,
        profile: run.profile_id.as_deref(), account, model: run.model.as_deref(), resets_ms, fields: limit_fields(lines), reply }, crate::daemon::now());
}

/// What Overseer decided about the limit `run` hit, if the log follows one: `switched` (another
/// account), `local` (a local model), `owner` (the owner moved it), `waiting` (said once, while no
/// other account is available), `retried` (sent again on the same account after the reset) or
/// `gave_up`. A final decision whose next turn runs on `next_run` waits for that turn's outcome.
pub fn log_decision_in(path: &Path, run: &str, decision: &str, to: Value, why: &str, next_run: Option<&str>, now_ms: i64) {
    let final_one = decision != "waiting";
    with_follow(path, |f| {
        let Some(open) = f.open.get_mut(run) else { return };
        if !final_one && open.waiting_said {
            return;
        }
        open.waiting_said = true;
        let open = open.clone();
        append(path, &json!({"v": 1, "kind": "decision", "id": open.id, "ms": now_ms, "run": run, "decision": decision, "final": final_one,
            "to": to, "why": why, "next_run": next_run, "after_ms": now_ms - open.ms}));
        if final_one {
            f.open.remove(run);
            if let Some(next) = next_run {
                f.watch.insert(next.to_string(), open);
            }
        }
    });
}

pub fn log_decision(run: &str, decision: &str, to: Value, why: &str, next_run: Option<&str>) {
    if on() {
        log_decision_in(&log_path(), run, decision, to, why, next_run, crate::daemon::now());
    }
}

/// How the turn after a decision went, when `run` is the one the log waits on: whether it
/// succeeded and how long after the limit it ended.
pub fn log_outcome_in(path: &Path, run: &str, ok: bool, status: &str, now_ms: i64) {
    with_follow(path, |f| {
        if let Some(open) = f.watch.remove(run) {
            append(path, &json!({"v": 1, "kind": "outcome", "id": open.id, "ms": now_ms, "run": run, "ok": ok, "status": status,
                "elapsed_ms": now_ms - open.ms}));
        }
    });
}

/// Called where a turn or a run ends, sometimes with the store locked: it reads no setting (a run
/// is only waited on when the log was on for its decision) and touches only the log.
pub fn log_outcome(run: &str, ok: bool, status: &str) {
    log_outcome_in(&log_path(), run, ok, status, crate::daemon::now());
}

/// `limits.log`: the log summed up by account, with the last limits joined to their decision and
/// outcome. Read only; nothing leaves this Mac.
pub fn summary_of(path: &Path, recent: usize) -> Value {
    let mut by_id: Vec<(String, Value)> = Vec::new();
    for r in records(path) {
        let Some(id) = r["id"].as_str() else { continue };
        let at = match by_id.iter().position(|(i, _)| i == id) {
            Some(at) => at,
            None => { by_id.push((id.to_string(), json!({"id": id}))); by_id.len() - 1 }
        };
        let entry = &mut by_id[at].1;
        match r["kind"].as_str() {
            Some("limit") => for k in ["ms", "run", "harness", "account", "model", "resets_ms", "fields", "reply"] { entry[k] = r[k].clone(); },
            Some("decision") => {
                if r["final"] == true || entry["decision"].is_null() {
                    entry["decision"] = json!({"decision": r["decision"], "to": r["to"], "why": r["why"], "after_ms": r["after_ms"]});
                }
            }
            Some("outcome") => entry["outcome"] = json!({"ok": r["ok"], "status": r["status"], "elapsed_ms": r["elapsed_ms"], "run": r["run"]}),
            _ => {}
        }
    }
    let mut accounts: std::collections::BTreeMap<String, Value> = Default::default();
    for (_, e) in &by_id {
        let name = format!("{} ({})", e["account"].as_str().unwrap_or("no account"), e["harness"].as_str().unwrap_or("?"));
        let a = accounts.entry(name).or_insert_with(|| json!({"limits": 0, "decisions": {}, "next_turn_ok": 0, "next_turn_failed": 0, "elapsed_ms": []}));
        a["limits"] = json!(a["limits"].as_i64().unwrap_or(0) + 1);
        let decision = e["decision"]["decision"].as_str().unwrap_or("undecided").to_string();
        a["decisions"][&decision] = json!(a["decisions"][&decision].as_i64().unwrap_or(0) + 1);
        match e["outcome"]["ok"].as_bool() {
            Some(true) => a["next_turn_ok"] = json!(a["next_turn_ok"].as_i64().unwrap_or(0) + 1),
            Some(false) => a["next_turn_failed"] = json!(a["next_turn_failed"].as_i64().unwrap_or(0) + 1),
            None => {}
        }
        if let (Some(ms), Some(list)) = (e["outcome"]["elapsed_ms"].as_i64(), a["elapsed_ms"].as_array_mut()) {
            list.push(json!(ms));
        }
    }
    let mut lines = Vec::new();
    for (name, a) in accounts.iter_mut() {
        let mut ms: Vec<i64> = a["elapsed_ms"].as_array().map(|l| l.iter().filter_map(Value::as_i64).collect()).unwrap_or_default();
        ms.sort_unstable();
        let median = (!ms.is_empty()).then(|| ms[ms.len() / 2]);
        a["median_elapsed_ms"] = json!(median);
        if let Some(o) = a.as_object_mut() {
            o.remove("elapsed_ms");
        }
        let decisions = a["decisions"].as_object().map(|o| o.iter().map(|(k, v)| format!("{k} {v}")).collect::<Vec<_>>().join(", ")).unwrap_or_default();
        let (ok, failed) = (a["next_turn_ok"].as_i64().unwrap_or(0), a["next_turn_failed"].as_i64().unwrap_or(0));
        lines.push(format!("{name}: {} limit(s); {decisions}; next turn succeeded {ok} of {}{}", a["limits"], ok + failed,
            median.map(|m| format!(", median {} s after the limit", (m + 500) / 1000)).unwrap_or_default()));
    }
    let recent: Vec<Value> = by_id[by_id.len().saturating_sub(recent)..].iter().map(|(_, e)| e.clone()).collect();
    json!({"path": path, "on": on(), "limits": by_id.len(), "accounts": accounts, "summary": lines, "recent": recent})
}

pub fn summary(p: &Value) -> Value {
    summary_of(&log_path(), p["recent"].as_u64().unwrap_or(20).clamp(0, 200) as usize)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn scrubbing_follows_record_py() {
        let now = 1_800_000_000;
        let init = json!({"type": "system", "subtype": "init", "cwd": "/Users/someone/repo", "session_id": "0f3c2b1a-1111-4222-8333-444455556666",
            "tools": ["Bash"], "model": "claude-haiku-5-5", "mcp_servers": [{"name": "private"}], "plugins": ["mine"], "claude_code_version": "2.1.311", "uuid": "0f3c2b1a-1111-4222-8333-444455556666"});
        assert_eq!(scrub(&init, "account", now), json!({"type": "system", "subtype": "init", "cwd": "{{CWD}}", "session_id": "{{SESSION}}",
            "tools": ["Bash"], "model": "claude-haiku-5-5", "claude_code_version": "2.1.311", "uuid": "redacted-uuid"}), "the machine's installed list is dropped");
        let event = json!({"type": "rate_limit_event", "rate_limit_info": {"status": "rejected", "resetsAt": now + 12_488, "rateLimitType": "five_hour"},
            "uuid": "u-1", "session_id": "s-1"});
        assert_eq!(scrub(&event, "account", now)["rate_limit_info"]["resetsAt"], "{{RESET:+12488}}", "a reset is kept as an offset");
        let words = json!({"type": "error", "message": "401 for owner.name+x@corp.example.com at /Users/owner/work/x.rs, cf-ray: 8f2a9c-SJC, request id: req_AbC123, msg_9z, toolu_01X, 0f3c2b1a-1111-4222-8333-444455556666",
            "item": {"id": "item_3"}, "request_id": "r-9", "timestamp": "2026-11-26T12:00:00Z", "thread_id": "t"});
        assert_eq!(scrub(&words, "account", now), json!({"type": "error",
            "message": "401 for account@example.invalid at {{CWD}}, cf-ray: redacted, request id: req_redacted, msg_redacted, toolu_redacted, 00000000-0000-4000-8000-000000000000",
            "item": {"id": "item_3"}, "request_id": "redacted-request_id", "timestamp": "2026-01-01T00:00:00.000Z", "thread_id": "{{SESSION}}"}));
    }

    #[test]
    fn the_last_turn_is_kept_and_nothing_of_overseers() {
        let raw = vec![
            json!({"t": 1_000, "s": "o", "d": "{\"type\":\"thread.started\",\"thread_id\":\"old\"}"}),
            json!({"t": 1_100, "s": "o", "d": "{\"type\":\"turn.completed\"}"}),
            json!({"t": 2_000, "s": "i", "d": "{\"prompt\":\"private prompt\"}"}),
            json!({"t": 2_000, "s": "o", "d": "[private native protocol frame]"}),
            json!({"t": 2_000, "s": "e", "d": "stderr owner@corp.example.com"}),
            json!({"t": 2_000, "s": "o", "d": "{\"type\":\"thread.started\",\"thread_id\":\"new\"}\n{\"type\":\"turn.started\"}"}),
            json!({"t": 2_100, "s": "o", "d": "{\"type\":\"error\",\"message\":\"You\u{2019}ve hit your usage limit. Try again later.\"}"}),
            json!({"t": 2_100, "s": "o", "d": "not json"}),
        ];
        assert_eq!(last_turn(&raw), vec![
            r#"{"thread_id":"{{SESSION}}","type":"thread.started"}"#.to_string(),
            r#"{"type":"turn.started"}"#.to_string(),
            "{\"message\":\"You\u{2019}ve hit your usage limit. Try again later.\",\"type\":\"error\"}".to_string(),
        ]);
    }

    fn fixture(account: &str, file: &str) -> Vec<String> {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("fixtures/recorded-accounts").join(account).join(file);
        std::fs::read_to_string(path).unwrap().lines().map(str::to_string).collect()
    }

    /// A limit keeps the tool's typed limit fields only, from the recorded shapes of each harness:
    /// never a message's words, the tool list or the session.
    #[test]
    fn a_limit_keeps_the_typed_limit_fields_only() {
        let claude = limit_fields(&fixture("work-claude", "claude/limit.jsonl"));
        assert_eq!(claude, vec![
            json!({"type": "rate_limit_event", "rate_limit_info": {"status": "rejected", "resetsAt": "{{RESET:+501531}}", "rateLimitType": "seven_day",
                "overageStatus": "rejected", "overageDisabledReason": "org_level_disabled", "isUsingOverage": false}}),
            json!({"type": "assistant", "error": "rate_limit", "api_error": "usage_limit_reached", "api_error_status": 429, "api_error_params": {"rate_limit_info": {"status": "rejected",
                "resetsAt": "{{RESET:+501531}}", "rateLimitType": "seven_day", "overageStatus": "rejected", "overageDisabledReason": "org_level_disabled", "isUsingOverage": false}}}),
            json!({"type": "result", "subtype": "success", "terminal_reason": "api_error", "is_error": true, "api_error": "usage_limit_reached", "api_error_status": 429}),
        ]);
        let codex = limit_fields(&fixture("work-chatgpt", "codex/limit.app-server.jsonl"));
        assert_eq!(codex, vec![
            json!({"method": "account/rateLimits/updated", "params": {"rateLimits": {"limitId": "codex", "limitName": null, "planType": "pro",
                "primary": {"usedPercent": 100, "windowDurationMins": 300, "resetsAt": "{{RESET:+12488}}"},
                "secondary": {"usedPercent": 41, "windowDurationMins": 10080, "resetsAt": "{{RESET:+400000}}"},
                "credits": null, "individualLimit": null, "normalModelSlug": null, "rateLimitReachedType": "rate_limit_reached", "spendControlReached": null}}}),
            json!({"method": "error", "params": {"error": {"codexErrorInfo": "usageLimitExceeded"}, "willRetry": false}}),
            json!({"method": "turn/completed", "params": {"turn": {"error": {"codexErrorInfo": "usageLimitExceeded"}}}}),
        ]);
        assert!(limit_fields(&fixture("work-chatgpt", "codex/limit.jsonl")).is_empty(), "codex exec reports words only");
        let all = serde_json::to_string(&[claude, codex]).unwrap();
        assert!(!all.contains("hit your") && !all.contains("tools") && !all.contains("SESSION"), "{all}");
    }

    fn log_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("limit-log-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn seen<'a>(run: &'a str, turn: &'a str) -> LimitSeen<'a> {
        LimitSeen { run, turn, task: "t-1", harness: "codex-app", profile: Some("p-a"), account: Some("Personal · ChatGPT A".into()),
            model: Some("gpt-5.6-luna"), resets_ms: Some(9_000), fields: vec![json!({"method": "error", "params": {"error": {"codexErrorInfo": "usageLimitExceeded"}}})], reply: None }
    }

    /// A limit, what Overseer decided (the wait said once), and how the next turn on the new account
    /// went, joined by the limit's id; after a restart the log goes on from the file.
    #[test]
    fn the_limit_log_follows_a_limit_to_the_next_turn() {
        let dir = log_dir("follow");
        let path = dir.join("limit-log.jsonl");
        log_limit_in(&path, &seen("r-1", "u-1"), 1_000);
        log_decision_in(&path, "r-1", "waiting", json!({"offers": []}), "no other allowed account was available", None, 2_000);
        log_decision_in(&path, "r-1", "waiting", json!({"offers": []}), "said once only", None, 3_000);
        log_outcome_in(&path, "r-1", false, "failed", 3_500);
        log_decision_in(&path, "r-other", "switched", json!({}), "no limit was logged for this run", Some("r-x"), 3_600);
        // A restart: the next decision and outcome are read back from the file.
        *FOLLOW.lock().unwrap() = None;
        log_decision_in(&path, "r-1", "switched", json!({"account": "Personal · ChatGPT B", "harness": "codex-app", "same_run": true}),
            "its account reached its usage limit", Some("r-1"), 4_000);
        *FOLLOW.lock().unwrap() = None;
        log_outcome_in(&path, "r-1", true, "completed", 61_000);
        log_outcome_in(&path, "r-1", true, "completed", 62_000);
        let lines: Vec<Value> = std::fs::read_to_string(&path).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        let kinds: Vec<(&str, &str)> = lines.iter().map(|l| (l["kind"].as_str().unwrap(), l["id"].as_str().unwrap())).collect();
        assert_eq!(kinds, [("limit", "r-1/u-1"), ("decision", "r-1/u-1"), ("decision", "r-1/u-1"), ("outcome", "r-1/u-1")]);
        assert_eq!(lines[0]["account"], "Personal · ChatGPT A");
        assert_eq!(lines[0]["fields"][0]["params"]["error"]["codexErrorInfo"], "usageLimitExceeded");
        assert_eq!((&lines[1]["decision"], &lines[1]["final"]), (&json!("waiting"), &json!(false)));
        assert_eq!((&lines[2]["decision"], &lines[2]["after_ms"], &lines[2]["to"]["account"]), (&json!("switched"), &json!(3_000), &json!("Personal · ChatGPT B")));
        assert_eq!((&lines[3]["ok"], &lines[3]["elapsed_ms"]), (&json!(true), &json!(60_000)));
        let summary = summary_of(&path, 5);
        assert_eq!(summary["limits"], 1);
        let account = &summary["accounts"]["Personal · ChatGPT A (codex-app)"];
        assert_eq!((&account["decisions"]["switched"], &account["next_turn_ok"], &account["median_elapsed_ms"]), (&json!(1), &json!(1), &json!(60_000)));
        assert_eq!(summary["summary"][0], "Personal · ChatGPT A (codex-app): 1 limit(s); switched 1; next turn succeeded 1 of 1, median 60 s after the limit");
        assert_eq!(summary["recent"][0]["decision"]["why"], "its account reached its usage limit");
        assert!(!std::fs::read_to_string(&path).unwrap().contains("hit your"), "no words of the tool's messages");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The log stays bounded: past its size it is turned over once, and still read whole.
    #[test]
    fn the_limit_log_is_bounded() {
        let dir = log_dir("bounded");
        let path = dir.join("limit-log.jsonl");
        std::fs::write(&path, format!("{}\n", "x".repeat(LOG_MAX as usize + 1))).unwrap();
        log_limit_in(&path, &seen("r-2", "u-2"), 5_000);
        assert!(path.with_extension("1.jsonl").exists() && std::fs::metadata(&path).unwrap().len() < 4096);
        assert_eq!(summary_of(&path, 5)["limits"], 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn saved_replies_are_bounded() {
        let dir = std::env::temp_dir().join(format!("limit-capture-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        for n in 0..(KEEP as i64 + 3) {
            save_in(&dir, "claude", &["{}".to_string()], 1_000 + n).unwrap();
        }
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), KEEP);
        assert!(save_in(&dir, "codex", &[], 1).unwrap().is_none(), "nothing to save, nothing written");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
