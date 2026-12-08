//! Open a session started in plain Claude Code or Codex (standalone audit G5). `claude --resume`
//! and `codex resume` go back to any past session; this lists an account's past sessions for the
//! folders open in the editor and continues one as an Overseer agent.
//!
//! * Listing reads only what the list shows: the first prompt, the timestamps, the folder, the
//!   branch and a message count. Lines are streamed, a transcript is read up to `SCAN_CAP` bytes
//!   (the count then reads "at least"), a line longer than `LINE_CAP` is skipped whole, malformed
//!   lines are skipped, and nothing is ever written to the harness's folders.
//! * Sources, per account (the same folder the harness itself uses, `mods::builtin::account_folder`):
//!   Claude Code's `CLAUDE_CONFIG_DIR/projects/<folder with every non-alphanumeric character as
//!   '-'>/<session id>.jsonl` (default `~/.claude`), Codex's
//!   `CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl` (default `~/.codex`), whose first line is the
//!   session's `session_meta`.
//! * Opening one makes an agent that is waiting for your message, with the earlier conversation in
//!   its chat (its last `IMPORT_TURNS` turns; earlier history stays in the session file). Its next
//!   message resumes the harness's own session: `claude --resume <id>` / `codex exec resume <id>`.
//!   Local mode continues in the session's own folder (your checkout, as `claude --resume` would).
//!   In a new worktree Codex still resumes its session by id; Claude Code finds a session only from
//!   the folder it started in, so there the new session is given the conversation so far instead
//!   (the chat says so).
use crate::daemon::{now, Daemon};
use crate::git;
use crate::paths;
use crate::store::{Profile, Run, Task, Workspace};
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// A transcript line longer than this is skipped whole (images and huge tool outputs).
const LINE_CAP: usize = 1 << 20;
/// Bytes of one transcript read for the list.
const SCAN_CAP: u64 = 8 << 20;
/// Bytes of the end of a transcript read for the chat.
const TAIL_CAP: u64 = 8 << 20;
/// Codex's first line (`session_meta`) can carry the base instructions.
const HEAD_CAP: usize = 512 << 10;
/// Codex rollout files looked at for one list (newest first).
const CODEX_FILES_CAP: usize = 4000;
/// Sessions in one list.
pub const LIST_LIMIT: usize = 200;
/// Turns of the earlier conversation shown in the chat.
pub const IMPORT_TURNS: usize = 30;
/// Characters of the earlier conversation shown in the chat, the latest kept.
const IMPORT_TEXT: usize = 400_000;
const TEXT_CAP: usize = 16_384;
/// The conversation handed to a new session (Claude Code in a new worktree), the latest kept.
const HANDOFF_CAP: usize = 24_000;

pub fn harness_name(family: &str) -> &'static str {
    if family == "claude" { "Claude Code" } else { "Codex" }
}

/// The folder name Claude Code keeps a working folder's sessions under.
pub fn claude_project_dir(cwd: &str) -> String {
    cwd.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.') && !id.starts_with('.')
}

fn clip(text: &str, limit: usize) -> String {
    if text.len() <= limit {
        return text.to_string();
    }
    let mut end = limit;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &text[..end])
}

fn first_line(text: &str, limit: usize) -> String {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default();
    let mut out: String = line.chars().take(limit).collect();
    if line.chars().count() > limit {
        out.push('…');
    }
    out
}

/// `2026-11-14T19:13:05.123Z` (or with an offset) in epoch milliseconds.
pub fn rfc3339_ms(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 19 || b[4] != b'-' || b[7] != b'-' || !(b[10] == b'T' || b[10] == b' ') || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let num = |r: std::ops::Range<usize>| s.get(r)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, se) = (num(0..4)?, num(5..7)?, num(8..10)?, num(11..13)?, num(14..16)?, num(17..19)?);
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || se > 60 {
        return None;
    }
    let mut rest = &s[19..];
    let mut ms = 0i64;
    if let Some(frac) = rest.strip_prefix('.') {
        let digits: String = frac.chars().take_while(|c| c.is_ascii_digit()).collect();
        let three: String = digits.chars().chain("000".chars()).take(3).collect();
        ms = three.parse().ok()?;
        rest = &frac[digits.len()..];
    }
    let offset_min = match rest {
        "" | "Z" | "z" => 0,
        _ => {
            let sign = match rest.as_bytes()[0] { b'+' => 1, b'-' => -1, _ => return None };
            let hm = rest[1..].replace(':', "");
            if hm.len() != 4 { return None; }
            sign * (hm[..2].parse::<i64>().ok()? * 60 + hm[2..].parse::<i64>().ok()?)
        }
    };
    // Days from the civil date (Howard Hinnant's algorithm).
    let (y2, m2) = if mo <= 2 { (y - 1, mo + 9) } else { (y, mo - 3) };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * m2 + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(((days * 86_400 + h * 3600 + mi * 60 + se) - offset_min * 60) * 1000 + ms)
}

/// Lines of a transcript, read up to `cap` bytes; a line longer than `LINE_CAP` is skipped whole.
struct Lines<R: Read> {
    r: BufReader<R>,
    read: u64,
    cap: u64,
    skipped: usize,
}

impl<R: Read> Lines<R> {
    fn new(r: R, cap: u64) -> Self {
        Lines { r: BufReader::with_capacity(64 << 10, r), read: 0, cap, skipped: 0 }
    }
    fn next_line(&mut self) -> Option<String> {
        loop {
            if self.read >= self.cap {
                return None;
            }
            let mut buf = Vec::new();
            let mut long = false;
            let mut any = false;
            loop {
                let avail = match self.r.fill_buf() { Ok(b) => b, Err(_) => return None };
                if avail.is_empty() {
                    break;
                }
                any = true;
                let (take, done) = match avail.iter().position(|b| *b == b'\n') {
                    Some(i) => (i + 1, true),
                    None => (avail.len(), false),
                };
                if !long {
                    if buf.len() + take > LINE_CAP {
                        long = true;
                        buf = Vec::new();
                    } else {
                        buf.extend_from_slice(&avail[..take]);
                    }
                }
                self.r.consume(take);
                self.read += take as u64;
                if done || self.read >= self.cap {
                    break;
                }
            }
            if !any {
                return None;
            }
            if long {
                self.skipped += 1;
                continue;
            }
            let text = String::from_utf8_lossy(&buf);
            let text = text.trim();
            if text.is_empty() {
                continue;
            }
            return Some(text.to_string());
        }
    }
}

fn mtime_ms(path: &Path) -> Option<i64> {
    let t = std::fs::metadata(path).ok()?.modified().ok()?;
    Some(t.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as i64)
}

fn canonical(path: &str) -> String {
    std::fs::canonicalize(path).map(|p| p.display().to_string()).unwrap_or_else(|_| path.trim_end_matches('/').to_string())
}

/// Whether `cwd` is `folder` or inside it.
fn within(cwd: &str, folder: &str) -> bool {
    cwd == folder || cwd.strip_prefix(folder).is_some_and(|rest| rest.starts_with('/')) || folder == "/"
}

/// What the list shows of one session.
#[derive(Debug, Clone, Default)]
pub struct Summary {
    pub harness: &'static str,
    pub id: String,
    pub file: PathBuf,
    pub bytes: u64,
    pub cwd: String,
    pub branch: Option<String>,
    pub title: Option<String>,
    pub first_prompt: String,
    pub started_ms: Option<i64>,
    pub last_ms: Option<i64>,
    pub messages: usize,
    /// The transcript was longer than the list reads: `messages` is at least this.
    pub capped: bool,
    pub skipped_lines: usize,
}

impl Summary {
    pub fn to_json(&self) -> Value {
        json!({"harness": self.harness, "session_id": self.id, "file": self.file.display().to_string(), "bytes": self.bytes,
            "cwd": self.cwd, "branch": self.branch, "title": self.title.clone().unwrap_or_else(|| first_line(&self.first_prompt, 80)),
            "first_prompt": clip(&self.first_prompt, 600), "started_ms": self.started_ms, "last_activity_ms": self.last_ms,
            "messages": self.messages, "messages_capped": self.capped, "skipped_lines": self.skipped_lines})
    }
}

/// The text of a Claude Code message's content (a string or text parts), and whether it is only
/// tool results.
fn claude_text(content: &Value) -> (String, bool) {
    match content {
        Value::String(t) => (t.clone(), false),
        Value::Array(parts) => {
            let text: Vec<&str> = parts.iter().filter(|p| p["type"] == "text").filter_map(|p| p["text"].as_str()).collect();
            let results = !parts.is_empty() && parts.iter().all(|p| p["type"] == "tool_result");
            (text.join("\n"), results)
        }
        _ => (String::new(), false),
    }
}

/// A Claude Code prompt that is not something you typed: a command's wrapper or its output,
/// an interruption note, Claude Code's own caveat.
fn claude_wrapper(text: &str) -> bool {
    let t = text.trim_start();
    t.is_empty() || t.starts_with("<command-") || t.starts_with("<local-command-") || t.starts_with("Caveat:")
        || t.starts_with("[Request interrupted") || t.starts_with("<system-reminder>") || t.starts_with("<bash-")
}

/// A Claude Code session file: what the list shows.
pub fn claude_summary(path: &Path) -> Option<Summary> {
    let id = path.file_stem()?.to_str()?.to_string();
    if !valid_id(&id) {
        return None;
    }
    let file = std::fs::File::open(path).ok()?;
    let bytes = file.metadata().ok()?.len();
    let mut lines = Lines::new(file, SCAN_CAP);
    let mut s = Summary { harness: "claude", id, file: path.to_path_buf(), bytes, capped: bytes > SCAN_CAP, ..Default::default() };
    let (mut custom, mut summary) = (None, None);
    let mut assistant_ids = std::collections::HashSet::new();
    let mut prompts = 0;
    while let Some(line) = lines.next_line() {
        let Ok(v) = serde_json::from_str::<Value>(&line) else { s.skipped_lines += 1; continue };
        match v["type"].as_str().unwrap_or_default() {
            "summary" => if summary.is_none() { summary = v["summary"].as_str().filter(|t| !t.trim().is_empty()).map(|t| first_line(t, 80)); },
            "custom-title" => if let Some(t) = v["customTitle"].as_str().filter(|t| !t.trim().is_empty()) { custom = Some(first_line(t, 80)); },
            kind @ ("user" | "assistant") => {
                if v["isSidechain"] == true {
                    continue;
                }
                if let Some(ts) = v["timestamp"].as_str().and_then(rfc3339_ms) {
                    s.started_ms.get_or_insert(ts);
                    s.last_ms = Some(ts);
                }
                if s.cwd.is_empty() {
                    if let Some(cwd) = v["cwd"].as_str() { s.cwd = cwd.to_string(); }
                }
                if let Some(branch) = v["gitBranch"].as_str().filter(|b| !b.is_empty() && *b != "HEAD") {
                    s.branch = Some(branch.to_string());
                }
                if kind == "user" {
                    if v["isMeta"] == true || v["isCompactSummary"] == true {
                        continue;
                    }
                    let (text, results) = claude_text(&v["message"]["content"]);
                    if results {
                        continue;
                    }
                    prompts += 1;
                    if s.first_prompt.is_empty() && !claude_wrapper(&text) {
                        s.first_prompt = text.trim().to_string();
                    }
                } else {
                    let (text, _) = claude_text(&v["message"]["content"]);
                    if !text.trim().is_empty() {
                        let key = v["message"]["id"].as_str().map(str::to_string).unwrap_or_else(|| format!("line-{}", lines.read));
                        assistant_ids.insert(key);
                    }
                }
            }
            _ => {}
        }
    }
    s.skipped_lines += lines.skipped;
    if prompts == 0 || s.cwd.is_empty() {
        return None;
    }
    s.messages = prompts + assistant_ids.len();
    s.title = custom.or(summary);
    if s.first_prompt.is_empty() {
        s.first_prompt = "(a command, no prompt)".into();
    }
    s.last_ms = s.last_ms.or_else(|| mtime_ms(path));
    Some(s)
}

/// Codex's `session_meta` line.
fn codex_meta(path: &Path) -> Option<Value> {
    let file = std::fs::File::open(path).ok()?;
    let mut lines = Lines::new(file, HEAD_CAP as u64);
    let line = lines.next_line()?;
    let v: Value = serde_json::from_str(&line).ok()?;
    let meta = if v["type"] == "session_meta" { v["payload"].clone() } else if v["id"].is_string() && v["cwd"].is_string() { v } else { return None };
    meta["id"].as_str().filter(|id| valid_id(id))?;
    Some(meta)
}

/// A Codex message's text parts.
fn codex_text(content: &Value) -> String {
    content.as_array().map(|parts| parts.iter().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join("\n")).unwrap_or_default()
}

/// Context Codex adds as a user message (instructions, the environment), not something you typed.
fn codex_wrapper(text: &str) -> bool {
    let t = text.trim_start();
    t.is_empty() || t.starts_with("<environment_context>") || t.starts_with("<user_instructions>") || t.starts_with("# AGENTS.md")
        || t.starts_with("<turn_aborted>") || t.starts_with("<user_shell_command>")
}

/// A Codex rollout file: what the list shows.
pub fn codex_summary(path: &Path, meta: &Value) -> Option<Summary> {
    let file = std::fs::File::open(path).ok()?;
    let bytes = file.metadata().ok()?.len();
    let mut s = Summary { harness: "codex", id: meta["id"].as_str()?.to_string(), file: path.to_path_buf(), bytes, capped: bytes > SCAN_CAP,
        cwd: meta["cwd"].as_str()?.to_string(), branch: meta["git"]["branch"].as_str().filter(|b| !b.is_empty()).map(str::to_string),
        started_ms: meta["timestamp"].as_str().and_then(rfc3339_ms), ..Default::default() };
    let mut lines = Lines::new(file, SCAN_CAP);
    let (mut events_user, mut items_user, mut events_agent, mut items_agent) = (0, 0, 0, 0);
    let (mut first_event, mut first_item) = (String::new(), String::new());
    while let Some(line) = lines.next_line() {
        let Ok(v) = serde_json::from_str::<Value>(&line) else { s.skipped_lines += 1; continue };
        if let Some(ts) = v["timestamp"].as_str().and_then(rfc3339_ms) {
            s.last_ms = Some(ts);
        }
        let p = &v["payload"];
        match (v["type"].as_str().unwrap_or_default(), p["type"].as_str().unwrap_or_default()) {
            ("event_msg", "user_message") => {
                events_user += 1;
                if first_event.is_empty() { first_event = p["message"].as_str().unwrap_or_default().trim().to_string(); }
            }
            ("event_msg", "agent_message") => events_agent += 1,
            ("response_item", "message") if p["role"] == "user" => {
                let text = codex_text(&p["content"]);
                if !codex_wrapper(&text) {
                    items_user += 1;
                    if first_item.is_empty() { first_item = text.trim().to_string(); }
                }
            }
            ("response_item", "message") if p["role"] == "assistant" => items_agent += 1,
            _ => {}
        }
    }
    s.skipped_lines += lines.skipped;
    // Codex records each prompt twice (as an event and as the model's input); either is the count.
    let prompts = events_user.max(items_user);
    if prompts == 0 {
        return None;
    }
    s.messages = prompts + items_agent.max(events_agent);
    s.first_prompt = if first_event.is_empty() { first_item } else { first_event };
    s.last_ms = s.last_ms.or_else(|| mtime_ms(path));
    Some(s)
}

fn sorted_dir(dir: &Path) -> Vec<PathBuf> {
    let mut entries: Vec<PathBuf> = std::fs::read_dir(dir).map(|rd| rd.filter_map(|e| e.ok().map(|e| e.path())).collect()).unwrap_or_default();
    entries.sort();
    entries.reverse();
    entries
}

/// Codex rollout files, newest first (their folders and names sort by date).
fn codex_files(home: &Path, cap: usize) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for year in sorted_dir(&home.join("sessions")).into_iter().filter(|p| p.is_dir()) {
        for month in sorted_dir(&year).into_iter().filter(|p| p.is_dir()) {
            for day in sorted_dir(&month).into_iter().filter(|p| p.is_dir()) {
                for file in sorted_dir(&day) {
                    let name = file.file_name().and_then(|n| n.to_str()).unwrap_or_default();
                    if name.starts_with("rollout-") && name.ends_with(".jsonl") && file.is_file() {
                        out.push(file);
                        if out.len() >= cap {
                            return out;
                        }
                    }
                }
            }
        }
    }
    out
}

/// Claude Code session files whose folder may be one of `folders` (or inside one).
fn claude_files(config: &Path, folders: &[String]) -> Vec<PathBuf> {
    let projects = config.join("projects");
    let names: Vec<String> = folders.iter().map(|f| claude_project_dir(f)).collect();
    let mut out = Vec::new();
    for dir in sorted_dir(&projects).into_iter().filter(|p| p.is_dir()) {
        let name = dir.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_string();
        if !names.iter().any(|n| name == *n || name.starts_with(&format!("{n}-"))) {
            continue;
        }
        for file in sorted_dir(&dir) {
            if file.extension().is_some_and(|e| e == "jsonl") && file.is_file() {
                out.push(file);
            }
        }
    }
    out
}

/// An account's past sessions in `folders` (canonical paths), newest first.
pub fn list(family: &str, config: &Path, folders: &[String]) -> Vec<Summary> {
    let mut out: Vec<Summary> = match family {
        "claude" => claude_files(config, folders).iter().filter_map(|f| claude_summary(f)).collect(),
        "codex" => codex_files(config, CODEX_FILES_CAP).iter().filter_map(|f| {
            let meta = codex_meta(f)?;
            let cwd = canonical(meta["cwd"].as_str()?);
            folders.iter().any(|folder| within(&cwd, folder)).then(|| codex_summary(f, &meta)).flatten()
        }).collect(),
        _ => Vec::new(),
    };
    for s in &mut out {
        s.cwd = canonical(&s.cwd);
    }
    out.retain(|s| folders.iter().any(|folder| within(&s.cwd, folder)));
    out.sort_by(|a, b| b.last_ms.cmp(&a.last_ms).then_with(|| a.id.cmp(&b.id)));
    out.truncate(LIST_LIMIT);
    out
}

/// The folders an account's past sessions ran in, newest first, each once (at most `cap`): the
/// `cwd` each Claude Code project folder's newest session records, and each Codex session's
/// `session_meta` `cwd`. Reads only the first lines of each file.
pub fn session_folders(family: &str, config: &Path, cap: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut push = |cwd: &str| {
        let cwd = canonical(cwd);
        if !cwd.is_empty() && !out.contains(&cwd) { out.push(cwd); }
    };
    match family {
        "claude" => {
            let mut dirs: Vec<(i64, PathBuf)> = sorted_dir(&config.join("projects")).into_iter().filter(|p| p.is_dir())
                .filter_map(|d| { let newest = sorted_dir(&d).into_iter().filter(|f| f.extension().is_some_and(|e| e == "jsonl"))
                    .max_by_key(|f| mtime_ms(f).unwrap_or(0))?; Some((mtime_ms(&newest).unwrap_or(0), newest)) }).collect();
            dirs.sort_by(|a, b| b.0.cmp(&a.0));
            for (_, file) in dirs {
                let Ok(f) = std::fs::File::open(&file) else { continue };
                let mut lines = Lines::new(f, HEAD_CAP as u64);
                while let Some(line) = lines.next_line() {
                    if let Some(cwd) = serde_json::from_str::<Value>(&line).ok().and_then(|v| v["cwd"].as_str().map(str::to_string)) {
                        push(&cwd);
                        break;
                    }
                }
            }
        }
        "codex" => {
            for f in codex_files(config, CODEX_FILES_CAP) {
                if let Some(cwd) = codex_meta(&f).and_then(|m| m["cwd"].as_str().map(str::to_string)) { push(&cwd); }
            }
        }
        _ => {}
    }
    out.truncate(cap);
    out
}

/// One account's session, found by its id in that account's own folder.
pub fn find(family: &str, config: &Path, id: &str) -> Result<Summary> {
    if !valid_id(id) {
        bail!("that is not a session id");
    }
    let found = match family {
        "claude" => sorted_dir(&config.join("projects")).into_iter().filter(|p| p.is_dir())
            .map(|dir| dir.join(format!("{id}.jsonl"))).find(|f| f.is_file()).and_then(|f| claude_summary(&f)),
        "codex" => codex_files(config, CODEX_FILES_CAP * 4).into_iter()
            .filter(|f| f.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.ends_with(&format!("-{id}.jsonl"))) || codex_meta(f).is_some_and(|m| m["id"] == id))
            .find_map(|f| { let meta = codex_meta(&f)?; (meta["id"] == id).then(|| codex_summary(&f, &meta)).flatten() }),
        _ => bail!("only Claude Code and Codex sessions can be opened"),
    };
    let mut s = found.ok_or_else(|| anyhow!("{} session {id} was not found in {}", harness_name(family), config.display()))?;
    s.cwd = canonical(&s.cwd);
    Ok(s)
}

/// One earlier turn for the chat: your message, then what the agent said and did.
#[derive(Debug, Clone)]
pub struct Turn {
    pub prompt: String,
    pub ts: Option<i64>,
    pub end: Option<i64>,
    /// `(kind, payload)`: `output`, `tool` and `tool_result` events as the chat draws them.
    pub items: Vec<(&'static str, Value)>,
}

impl Turn {
    fn size(&self) -> usize {
        self.prompt.len() + self.items.iter().map(|(_, p)| p.to_string().len()).sum::<usize>()
    }
}

/// The earlier conversation of a session, the latest `IMPORT_TURNS` turns.
#[derive(Debug, Default)]
pub struct History {
    pub turns: Vec<Turn>,
    /// Turns before the shown ones (or the file was read only from its end).
    pub earlier: bool,
    pub total: usize,
}

fn open_tail(path: &Path) -> Result<(Lines<std::fs::File>, bool)> {
    let mut file = std::fs::File::open(path)?;
    let len = file.metadata()?.len();
    let mut lines;
    let from_end = len > TAIL_CAP;
    if from_end {
        file.seek(SeekFrom::Start(len - TAIL_CAP))?;
        lines = Lines::new(file, TAIL_CAP);
        // The first line is cut; skip it.
        let mut skip = Vec::new();
        let _ = lines.r.read_until(b'\n', &mut skip);
        lines.read += skip.len() as u64;
    } else {
        lines = Lines::new(file, TAIL_CAP);
    }
    Ok((lines, from_end))
}

fn push_turn(turns: &mut std::collections::VecDeque<Turn>, total: &mut usize, turn: Turn) {
    *total += 1;
    turns.push_back(turn);
    if turns.len() > IMPORT_TURNS {
        turns.pop_front();
    }
}

fn finish(turns: std::collections::VecDeque<Turn>, total: usize, from_end: bool) -> History {
    let mut turns: Vec<Turn> = turns.into_iter().collect();
    let mut size: usize = turns.iter().map(Turn::size).sum();
    while size > IMPORT_TEXT && turns.len() > 1 {
        size -= turns[0].size();
        turns.remove(0);
    }
    History { earlier: from_end || turns.len() < total, total, turns }
}

/// Claude Code's transcript, through the same reading of its messages as a live turn's stream.
pub fn claude_history(path: &Path) -> Result<History> {
    let (mut lines, from_end) = open_tail(path)?;
    let mut turns = std::collections::VecDeque::new();
    let mut total = 0;
    let mut current: Option<Turn> = None;
    while let Some(line) = lines.next_line() {
        let Ok(mut v) = serde_json::from_str::<Value>(&line) else { continue };
        let kind = v["type"].as_str().unwrap_or_default().to_string();
        if !matches!(kind.as_str(), "user" | "assistant") || v["isSidechain"] == true || v["isMeta"] == true {
            continue;
        }
        let ts = v["timestamp"].as_str().and_then(rfc3339_ms);
        if kind == "user" {
            let (text, results) = claude_text(&v["message"]["content"]);
            if !results {
                if text.trim_start().starts_with("[Request interrupted") || v["isCompactSummary"] == true {
                    continue;
                }
                if let Some(t) = current.take() {
                    push_turn(&mut turns, &mut total, t);
                }
                current = Some(Turn { prompt: clip(text.trim(), TEXT_CAP), ts, end: ts, items: Vec::new() });
                continue;
            }
        }
        let Some(turn) = current.as_mut() else { continue };
        turn.end = ts.or(turn.end);
        // A transcript line is a stream line with its own bookkeeping; read it as the stream is.
        if let Some(o) = v.as_object_mut() {
            o.remove("parent_tool_use_id");
        }
        for norm in crate::adapters::parse_claude(&v) {
            match norm {
                crate::adapters::Norm::Text { role, text } if role == "assistant" => turn.items.push(("output", json!({"role": role, "text": text}))),
                crate::adapters::Norm::Tool { name, id, summary } => turn.items.push(("tool", json!({"name": name, "id": id, "summary": summary}))),
                crate::adapters::Norm::ToolDetail { id, input, output, status, is_error, exit_code } => turn.items.push(("tool_result", json!({"id": id, "input": input, "output": output, "status": status, "is_error": is_error, "exit_code": exit_code}))),
                _ => {}
            }
        }
    }
    if let Some(t) = current.take() {
        push_turn(&mut turns, &mut total, t);
    }
    Ok(finish(turns, total, from_end))
}

fn codex_tool(name: &str, args: &Value) -> (String, Value, String) {
    match name {
        "shell" | "shell_command" | "exec_command" | "local_shell" | "container.exec" => {
            let cmd = match args.get("command").or_else(|| args.get("cmd")) {
                Some(Value::Array(parts)) => {
                    let parts: Vec<&str> = parts.iter().filter_map(Value::as_str).collect();
                    // `["bash", "-lc", "<script>"]`: the script is the command.
                    if parts.len() == 3 && parts[1] == "-lc" { parts[2].to_string() } else { parts.join(" ") }
                }
                Some(Value::String(s)) => s.clone(),
                _ => String::new(),
            };
            ("shell".into(), json!({"command": cmd}), cmd)
        }
        "apply_patch" => {
            let patch = args.as_str().map(str::to_string).or_else(|| args["input"].as_str().map(str::to_string)).unwrap_or_default();
            let files: Vec<&str> = patch.lines().filter_map(|l| l.strip_prefix("*** Update File: ").or_else(|| l.strip_prefix("*** Add File: ")).or_else(|| l.strip_prefix("*** Delete File: "))).collect();
            ("apply_patch".into(), Value::Null, files.join(", "))
        }
        other => (other.to_string(), args.clone(), clip(&args.to_string(), 1000)),
    }
}

/// Codex's rollout file: your messages, its replies, and its commands and edits.
pub fn codex_history(path: &Path) -> Result<History> {
    let (mut lines, from_end) = open_tail(path)?;
    let mut turns = std::collections::VecDeque::new();
    let mut total = 0;
    let mut current: Option<Turn> = None;
    // Codex records a prompt both as an event and as the model's input; the events are the ones
    // you typed. Older files have only the input.
    let mut saw_event_prompt = false;
    let mut from_item = false;
    while let Some(line) = lines.next_line() {
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        let ts = v["timestamp"].as_str().and_then(rfc3339_ms);
        let p = &v["payload"];
        let start = |turns: &mut std::collections::VecDeque<Turn>, total: &mut usize, current: &mut Option<Turn>, text: &str| {
            if let Some(t) = current.take() {
                push_turn(turns, total, t);
            }
            *current = Some(Turn { prompt: clip(text.trim(), TEXT_CAP), ts, end: ts, items: Vec::new() });
        };
        // A reply is recorded as an event and as the model's output: the same text once.
        let reply = |current: &mut Option<Turn>, text: &str| {
            let Some(t) = current.as_mut() else { return };
            t.end = ts.or(t.end);
            let text = clip(text, TEXT_CAP);
            if !t.items.iter().any(|(k, p)| *k == "output" && p["text"] == text.as_str()) {
                t.items.push(("output", json!({"role": "assistant", "text": text})));
            }
        };
        match (v["type"].as_str().unwrap_or_default(), p["type"].as_str().unwrap_or_default()) {
            ("event_msg", "user_message") => {
                let text = p["message"].as_str().unwrap_or_default();
                // The same prompt, just recorded as the model's input: that turn is this one.
                let same = from_item && current.as_ref().is_some_and(|t| t.items.is_empty() && t.prompt == clip(text.trim(), TEXT_CAP));
                saw_event_prompt = true;
                from_item = false;
                if !same {
                    start(&mut turns, &mut total, &mut current, text);
                }
            }
            ("response_item", "message") if p["role"] == "user" => {
                let text = codex_text(&p["content"]);
                if !saw_event_prompt && !codex_wrapper(&text) {
                    start(&mut turns, &mut total, &mut current, &text);
                    from_item = true;
                }
            }
            ("response_item", "message") if p["role"] == "assistant" => reply(&mut current, &codex_text(&p["content"])),
            ("event_msg", "agent_message") => reply(&mut current, p["message"].as_str().unwrap_or_default()),
            ("response_item", kind @ ("function_call" | "custom_tool_call" | "local_shell_call")) => {
                let Some(t) = current.as_mut() else { continue };
                t.end = ts.or(t.end);
                let id = p["call_id"].as_str().or(p["id"].as_str()).map(str::to_string);
                let (name, args) = match kind {
                    "function_call" => (p["name"].as_str().unwrap_or("tool").to_string(), p["arguments"].as_str().and_then(|a| serde_json::from_str(a).ok()).unwrap_or_else(|| p["arguments"].clone())),
                    "custom_tool_call" => (p["name"].as_str().unwrap_or("tool").to_string(), p["input"].clone()),
                    _ => ("local_shell".to_string(), p["action"].clone()),
                };
                let (name, input, summary) = codex_tool(&name, &args);
                t.items.push(("tool", json!({"name": name, "id": id, "summary": summary})));
                if let Some(id) = id {
                    t.items.push(("tool_result", json!({"id": id, "input": if input.is_null() { Value::Null } else { input }, "output": null, "status": "started", "is_error": false})));
                }
            }
            ("response_item", "function_call_output" | "custom_tool_call_output") => {
                let Some(t) = current.as_mut() else { continue };
                let Some(id) = p["call_id"].as_str() else { continue };
                let raw = &p["output"];
                // Shell output is often `{"output": "...", "metadata": {"exit_code": 0}}` as text.
                let parsed: Option<Value> = raw.as_str().and_then(|s| serde_json::from_str(s).ok());
                let (text, exit) = match &parsed {
                    Some(o) if o["output"].is_string() => (o["output"].as_str().unwrap_or_default().to_string(), o["metadata"]["exit_code"].as_i64()),
                    _ => (raw.as_str().map(str::to_string).unwrap_or_else(|| raw["content"].as_str().map(str::to_string).unwrap_or_else(|| raw.to_string())), None),
                };
                let failed = exit.is_some_and(|c| c != 0) || p["success"] == false;
                t.items.push(("tool_result", json!({"id": id, "input": null, "output": clip(&text, 8192), "status": if failed { "failed" } else { "completed" }, "is_error": failed})));
            }
            _ => {}
        }
    }
    if let Some(t) = current.take() {
        push_turn(&mut turns, &mut total, t);
    }
    Ok(finish(turns, total, from_end))
}

/// The conversation as text, for a new session that cannot resume this one.
fn handoff_text(history: &History) -> String {
    let mut parts = Vec::new();
    for t in &history.turns {
        parts.push(format!("You: {}", clip(&t.prompt, 4000)));
        for (kind, p) in &t.items {
            if *kind == "output" {
                parts.push(format!("Agent: {}", clip(p["text"].as_str().unwrap_or_default(), 4000)));
            } else if *kind == "tool" {
                parts.push(format!("[tool {}] {}", p["name"].as_str().unwrap_or("tool"), clip(p["summary"].as_str().unwrap_or_default(), 300)));
            }
        }
    }
    let mut text = parts.join("\n\n");
    if text.len() > HANDOFF_CAP {
        let mut start = text.len() - HANDOFF_CAP;
        while !text.is_char_boundary(start) {
            start += 1;
        }
        text = format!("…{}", &text[start..]);
    }
    text
}

fn family(harness: &str) -> Result<&'static str> {
    match harness {
        "claude" => Ok("claude"),
        "codex" | "codex-app" => Ok("codex"),
        _ => bail!("only Claude Code and Codex sessions can be opened"),
    }
}

impl Daemon {
    /// Accounts whose sessions a list reads: one per account folder (two accounts that share a
    /// folder, such as two desktop-linked ones, are read once).
    fn session_accounts(&self, harness: Option<&str>, profile_id: Option<&str>) -> Result<Vec<(Profile, &'static str, PathBuf, &'static str)>> {
        let wanted = harness.map(family).transpose()?;
        let profiles = self.store.lock().unwrap().profiles()?;
        let mut out: Vec<(Profile, &'static str, PathBuf, &'static str)> = Vec::new();
        for p in profiles {
            let Ok(fam) = family(&p.harness) else { continue };
            if wanted.is_some_and(|w| w != fam) || profile_id.is_some_and(|id| id != p.id) {
                continue;
            }
            let (folder, kind) = crate::mods::builtin::account_folder_for(fam, Some(&p));
            if out.iter().any(|(_, f, existing, _)| *f == fam && *existing == folder) {
                continue;
            }
            out.push((p, fam, folder, kind));
        }
        Ok(out)
    }

    /// The folders of every account's past Claude Code and Codex sessions (at most `cap`), for
    /// Overseer chat's `find_repos`.
    pub(crate) fn session_folders(&self, cap: usize) -> Result<Vec<String>> {
        let mut out: Vec<String> = Vec::new();
        for (_, fam, folder, _) in self.session_accounts(None, None)? {
            for f in session_folders(fam, &folder, cap) {
                if !out.contains(&f) { out.push(f); }
            }
        }
        out.truncate(cap);
        Ok(out)
    }

    /// `harness.sessions`: each account's past Claude Code and Codex sessions in these folders.
    pub fn harness_sessions(&self, p: &Value) -> Result<Value> {
        let folders: Vec<String> = match &p["folders"] {
            Value::Array(list) if !list.is_empty() && list.len() <= 16 => list.iter()
                .map(|f| f.as_str().filter(|f| Path::new(f).is_absolute()).map(canonical).ok_or_else(|| anyhow!("folders must be absolute paths")))
                .collect::<Result<_>>()?,
            _ => bail!("folders must be a list of 1 to 16 folders"),
        };
        let mut sessions = Vec::new();
        let mut read = Vec::new();
        for (profile, fam, folder, kind) in self.session_accounts(p["harness"].as_str(), p["profile_id"].as_str())? {
            let found = list(fam, &folder, &folders);
            let source = if fam == "claude" { folder.join("projects") } else { folder.join("sessions") };
            read.push(json!({"harness": fam, "profile_id": profile.id, "profile_name": profile.name, "kind": kind,
                "folder": source.display().to_string(), "exists": source.is_dir(), "sessions": found.len()}));
            for s in found {
                let mut row = s.to_json();
                row["profile_id"] = json!(profile.id);
                row["profile_name"] = json!(profile.name);
                row["account_kind"] = json!(kind);
                let git = git::toplevel(Path::new(&s.cwd)).ok();
                row["git"] = json!(git.is_some());
                row["exists"] = json!(Path::new(&s.cwd).is_dir());
                sessions.push(row);
            }
        }
        sessions.sort_by(|a, b| b["last_activity_ms"].as_i64().cmp(&a["last_activity_ms"].as_i64()));
        sessions.truncate(LIST_LIMIT);
        Ok(json!({"folders": folders, "read": read, "sessions": sessions, "limit": LIST_LIMIT}))
    }

    /// `harness.session.open`: an agent that continues one of these sessions, waiting for your
    /// message, with the earlier conversation in its chat.
    pub fn open_harness_session(self: &Arc<Self>, p: &Value) -> Result<Value> {
        let harness = p["harness"].as_str().ok_or_else(|| anyhow!("harness is required"))?;
        let fam = family(harness)?;
        let profile_id = p["profile_id"].as_str().ok_or_else(|| anyhow!("profile_id is required"))?;
        let profile = self.profile(profile_id)?;
        if family(&profile.harness).ok() != Some(fam) {
            bail!("{} is not a {} account", profile.name, harness_name(fam));
        }
        let id = p["session_id"].as_str().ok_or_else(|| anyhow!("session_id is required"))?;
        let mode = p["workspace_mode"].as_str().unwrap_or("current");
        if !matches!(mode, "current" | "worktree") {
            bail!("workspace_mode must be current (your checkout) or worktree");
        }
        let (folder, _) = crate::mods::builtin::account_folder_for(fam, Some(&profile));
        let session = find(fam, &folder, id)?;
        let cwd = PathBuf::from(&session.cwd);
        if !cwd.is_dir() {
            bail!("the session's folder {} is no longer there", session.cwd);
        }
        // The session's own checkout, and the repository it is filed under.
        let (checkout, repo) = git::checkout_and_repo(&cwd).map_err(|_| anyhow!("{} is not in a Git repository; Overseer agents work in one", session.cwd))?;
        let common = git::common_dir(&checkout)?;
        let history = if fam == "claude" { claude_history(&session.file)? } else { codex_history(&session.file)? };
        let name = harness_name(fam);
        let title = p["title"].as_str().filter(|t| !t.trim().is_empty()).map(|t| first_line(t, 60))
            .unwrap_or_else(|| session.title.clone().unwrap_or_else(|| first_line(&session.first_prompt, 60)));
        let run_harness = if fam == "claude" { "claude" } else { "codex-app" };
        let short = || uuid::Uuid::new_v4().simple().to_string()[..12].to_string();
        // Where it continues: your checkout (the session's own folder), or a new worktree.
        let (ws, fork_commit, provenance) = if mode == "current" {
            let path = cwd.display().to_string();
            let root = checkout.display().to_string();
            for at in [&path, &root] {
                if let Some(run) = self.active_writer(at)? {
                    bail!("this checkout already has an agent working in it ({}); open the session when it has finished, or in a new worktree", run.title);
                }
            }
            let status = git::status(&checkout)?;
            let (fork, prov) = match (git::default_branch(&checkout), git::head(&checkout)) {
                (Some(base), Some(h)) => match git::merge_base(&checkout, &base, &h) {
                    Some(mb) => (Some(mb.clone()), format!("detected candidate: merge-base of {base} and HEAD ({mb}); not recorded when the branch was created")),
                    None => (None, format!("unknown: {base} shares no history with HEAD")),
                },
                _ => (None, "unknown: no integration branch or HEAD commit".into()),
            };
            (Workspace { id: format!("w-{}", short()), path, repo_root: repo.display().to_string(), common_dir: common.display().to_string(),
                kind: "current".into(), branch: status.branch.clone(), owner_run_id: None, initial_dirty: serde_json::to_value(&status)?,
                created_ms: now(), removed_ms: None }, fork, prov)
        } else {
            let start = git::rev_parse(&checkout, "HEAD").ok_or_else(|| anyhow!("the repository has no commit to branch from"))?;
            let parent = paths::project_worktrees_dir(&repo, &common.display().to_string())?;
            std::fs::create_dir_all(&parent)?;
            let parent = std::fs::canonicalize(&parent)?;
            let (planned_path, planned_branch) = git::plan_worktree_add(&repo, &parent, &title)?;
            let (path, branch) = git::worktree_add_planned(&repo, &planned_path, &planned_branch, &start)?;
            let _ = crate::worktree_setup::copy_included(&checkout, &path);
            (Workspace { id: format!("w-{}", short()), path: path.display().to_string(), repo_root: repo.display().to_string(),
                common_dir: common.display().to_string(), kind: "worktree".into(), branch: Some(branch.clone()), owner_run_id: None,
                initial_dirty: json!({"clean": true}), created_ms: now(), removed_ms: None },
                Some(start.clone()), format!("recorded: worktree branch {branch} created from HEAD at {start}"))
        };
        let remove_worktree = |ws: &Workspace| if ws.kind == "worktree" {
            let _ = git::worktree_remove(&repo, Path::new(&ws.path));
            if let Some(branch) = &ws.branch { let _ = git::git(&repo, &["branch", "-D", branch]); }
        };
        let made = (|| -> Result<Value> {
            self.store.lock().unwrap().insert_workspace(&ws)?;
            let snapshot = self.take_snapshot(&ws, "task-start")?;
            // Claude Code finds a session only from the folder it started in; in a new worktree
            // the new session is given the conversation so far instead.
            let native = fam == "codex" || mode == "current";
            let how = if native {
                format!("Your next message resumes {name}'s own session {id} in {}.", ws.path)
            } else {
                format!("{name} resumes a session only in the folder it started in, so your next message starts a new session in this worktree, given the conversation so far from the session file.")
            };
            let continuation = if native {
                json!({"mode": "native", "session": id, "at": null, "fork": true})
            } else {
                let said = handoff_text(&history);
                json!({"mode": "handoff", "why": how, "context": format!(
                    "[From Overseer: this agent continues a {name} session from {}. {name} cannot resume it in this worktree, so this is the conversation so far, from its session file{}.]\n\n<conversation>\n{said}\n</conversation>",
                    session.cwd, if history.earlier { " (its latest part)" } else { "" })})
            };
            let task = Task { id: format!("t-{}", short()), title: title.clone(), prompt: session.first_prompt.clone(), repo_root: repo.display().to_string(),
                target_ref: None, workspace_id: ws.id.clone(), start_snapshot: Some(snapshot.id.clone()), fork_commit, fork_provenance: Some(provenance),
                created_ms: now(), archived_ms: None };
            let program = crate::adapters::resolve_program(run_harness);
            let run = Run { id: format!("r-{}", short()), task_id: task.id.clone(), parent_run_id: None, harness: run_harness.into(),
                harness_version: program.as_deref().and_then(crate::adapters::version_of), profile_id: Some(profile.id.clone()),
                model: None, effort: None, workspace_id: ws.id.clone(), native_id: native.then(|| id.to_string()), status: "completed".into(),
                exit_reason: Some(format!("opened from {name}; waiting for your message")), created_ms: now(), ended_ms: Some(now()),
                title: title.clone(), relation_source: None, relation_confidence: None, capabilities: crate::adapters::capabilities(run_harness),
                process_generation: 0, attention: None };
            let opened = json!({"harness": fam, "session_id": id, "file": session.file.display().to_string(), "cwd": session.cwd,
                "folder": folder.display().to_string(), "mode": mode, "native": native});
            let mut meta = json!({"approval": "on-request", "sandbox": "workspace-write", "auto_routing": false, "swarm_worker": false,
                "resume_first_turn": false, "opened_session": opened, "fork_origin": continuation});
            if !native {
                // The next launch only: a new session given the conversation so far (as after a rewind).
                meta["rewind"] = continuation.clone();
            }
            let store = self.store.lock().unwrap();
            store.conn.execute_batch("SAVEPOINT open_session")?;
            let writes = (|| -> Result<()> {
                store.insert_task(&task)?;
                store.insert_run(&run)?;
                store.conn.execute("UPDATE runs SET launch=?2 WHERE id=?1", rusqlite::params![run.id, json!({"generic": meta}).to_string()])?;
                // The earlier turns, numbered before this agent's own (which start at 1).
                let shown = history.turns.len() as i64;
                for (i, t) in history.turns.iter().enumerate() {
                    let n = i as i64 - shown;
                    let ts = t.ts.unwrap_or_else(now);
                    let turn = json!({"id": format!("{}-earlier-{}", run.id, i + 1), "run_id": run.id, "n": n, "prompt": t.prompt,
                        "snapshot_id": null, "started_ms": ts, "ended_ms": t.end.unwrap_or(ts), "status": "completed"});
                    store.insert_event(ts, Some(&task.id), Some(&run.id), "turn_started", "harness", "exact", &json!({"turn": turn, "copied": true, "imported": true}))?;
                    for (kind, payload) in &t.items {
                        store.insert_event(t.end.unwrap_or(ts), Some(&task.id), Some(&run.id), kind, "harness", "exact", payload)?;
                    }
                    store.insert_event(t.end.unwrap_or(ts), Some(&task.id), Some(&run.id), "turn_done", "harness", "exact", &json!({"ok": true, "imported": true}))?;
                }
                Ok(())
            })();
            match writes {
                Ok(()) => store.conn.execute_batch("RELEASE open_session")?,
                Err(error) => {
                    let _ = store.conn.execute_batch("ROLLBACK TO open_session; RELEASE open_session");
                    return Err(error);
                }
            }
            drop(store);
            Ok(json!({"task": task, "run": run, "how": how, "native": native}))
        })();
        let made = match made {
            Ok(made) => made,
            Err(error) => {
                remove_worktree(&ws);
                let _ = self.store.lock().unwrap().conn.execute("DELETE FROM workspaces WHERE id=?1", [&ws.id]);
                return Err(error);
            }
        };
        let run_id = made["run"]["id"].as_str().unwrap_or_default().to_string();
        let how = made["how"].as_str().unwrap_or_default().to_string();
        let shown = history.turns.len();
        self.emit(made["task"]["id"].as_str(), Some(&run_id), "session_opened", "user", "exact", json!({
            "harness": fam, "session_id": id, "file": session.file.display().to_string(), "cwd": session.cwd, "mode": mode,
            "native": made["native"], "shown_turns": shown, "total_turns": history.total, "earlier": history.earlier, "how": how}))?;
        Ok(json!({"task": made["task"], "run": self.run(&run_id)?, "workspace": ws, "how": how, "shown_turns": shown,
            "total_turns": history.total, "earlier": history.earlier, "file": session.file.display().to_string()}))
    }

    /// The folders Overseer chat's `sessions` tool reads by default: the repositories and folders
    /// of the workspaces Overseer knows (newest first), each once, only those still there.
    fn known_session_folders(&self) -> Result<(Vec<String>, usize)> {
        let mut workspaces = self.store.lock().unwrap().workspaces()?;
        workspaces.retain(|w| w.removed_ms.is_none());
        workspaces.sort_by(|a, b| b.created_ms.cmp(&a.created_ms));
        let mut folders: Vec<String> = Vec::new();
        for w in &workspaces {
            for f in [&w.repo_root, &w.path] {
                if Path::new(f).is_absolute() && Path::new(f).is_dir() {
                    let f = canonical(f);
                    if !folders.contains(&f) {
                        folders.push(f);
                    }
                }
            }
        }
        let all = folders.len();
        folders.truncate(SESSION_FOLDERS);
        let left = all - folders.len();
        Ok((folders, left))
    }

    /// Overseer chat's `sessions` tool: past Claude Code and Codex sessions in some folders, one
    /// line each, with what `open_session` needs. A query keeps sessions whose title, first
    /// prompt, folder or branch contain it (plain text, any case); Overseer chat judges the rest.
    pub(crate) fn sessions_tool_text(&self, args: &Value) -> Result<String> {
        let (folders, more_folders) = match args["folders"].as_array() {
            Some(list) if !list.is_empty() => (list.clone(), 0),
            _ => {
                let (known, more) = self.known_session_folders()?;
                if known.is_empty() {
                    bail!("Overseer knows no folders yet; name the folders to look in");
                }
                (known.into_iter().map(Value::String).collect(), more)
            }
        };
        let listed = self.harness_sessions(&json!({"folders": folders}))?;
        let query = args["query"].as_str().map(str::trim).filter(|q| !q.is_empty()).map(str::to_lowercase);
        let all = listed["sessions"].as_array().cloned().unwrap_or_default();
        let matching: Vec<&Value> = all.iter().filter(|s| query.as_ref().is_none_or(|q| {
            ["title", "first_prompt", "cwd", "branch"].iter().any(|k| s[*k].as_str().is_some_and(|v| v.to_lowercase().contains(q.as_str())))
        })).collect();
        let mut lines: Vec<String> = matching.iter().take(SESSIONS_SHOWN).map(|s| {
            let fam = s["harness"].as_str().unwrap_or_default();
            format!("session {} · account {} · {} · {} · {} · folder {} · branch {} · {} · first prompt: {}",
                s["session_id"].as_str().unwrap_or_default(), s["profile_id"].as_str().unwrap_or_default(), harness_name(fam),
                s["profile_name"].as_str().unwrap_or_default(), s["last_activity_ms"].as_i64().map(local_time).unwrap_or_else(|| "date unknown".into()),
                s["cwd"].as_str().unwrap_or_default(), s["branch"].as_str().unwrap_or("unknown"),
                first_line(s["title"].as_str().unwrap_or_default(), 80), first_line(s["first_prompt"].as_str().unwrap_or_default(), 160))
        }).collect();
        let read: Vec<&str> = listed["folders"].as_array().map(|f| f.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
        if lines.is_empty() {
            lines.push(match &query {
                Some(q) => format!("No Claude Code or Codex session in these folders has {q:?} in its title, first prompt, folder or branch."),
                None => "No Claude Code or Codex session in these folders.".into(),
            });
        }
        if matching.len() > SESSIONS_SHOWN {
            lines.push(format!("{} more not shown (newest first); narrow with a query or folders.", matching.len() - SESSIONS_SHOWN));
        }
        if all.len() >= LIST_LIMIT {
            lines.push(format!("Only the newest {LIST_LIMIT} sessions in these folders were searched."));
        }
        lines.push(format!("Folders read: {}{}.", read.join(", "), if more_folders > 0 { format!(" ({more_folders} more known folders not read; name them to read them)") } else { String::new() }));
        Ok(lines.join("\n"))
    }

    /// Overseer chat's `open_session` tool: one session as an agent waiting for the owner's
    /// message (no turn is sent), Local in its own folder unless a worktree is asked for.
    pub(crate) fn open_session_tool_text(self: &Arc<Self>, args: &Value) -> Result<String> {
        let id = args["session"].as_str().filter(|s| !s.is_empty()).ok_or_else(|| anyhow!("session is required: the id the sessions tool gave"))?;
        let mode = match args["workspace"].as_str().unwrap_or("local") {
            "local" | "current" => "current",
            "worktree" => "worktree",
            other => bail!("workspace must be local or worktree, not {other}"),
        };
        let account = match args["account"].as_str().filter(|a| !a.is_empty()) {
            Some(a) => self.profile(a).map_err(|_| anyhow!("there is no account {a}"))?,
            None => {
                let found: Vec<Profile> = self.session_accounts(None, None)?.into_iter()
                    .filter(|(_, fam, folder, _)| find(fam, folder, id).is_ok()).map(|(p, ..)| p).collect();
                match found.len() {
                    0 => bail!("no Claude Code or Codex account has a session {id}"),
                    1 => found.into_iter().next().unwrap(),
                    _ => bail!("session {id} is in more than one account ({}); name the account", found.iter().map(|p| p.id.as_str()).collect::<Vec<_>>().join(", ")),
                }
            }
        };
        let opened = self.open_harness_session(&json!({"harness": account.harness, "profile_id": account.id, "session_id": id, "workspace_mode": mode}))?;
        let ws = &opened["workspace"];
        Ok(format!("Opened session {id} as agent {} ({}) · {} · folder {} · branch {}. No turn was sent and nothing was edited; the owner's next message to it resumes the session.",
            opened["run"]["id"].as_str().unwrap_or_default(), opened["run"]["title"].as_str().unwrap_or_default(),
            if mode == "current" { "Local" } else { "new worktree" }, ws["path"].as_str().unwrap_or_default(), ws["branch"].as_str().unwrap_or("detached")))
    }
}

/// Folders one `sessions` call reads by default (the most `harness.sessions` takes).
const SESSION_FOLDERS: usize = 16;
/// Sessions one `sessions` call shows.
const SESSIONS_SHOWN: usize = 20;

/// A time as the owner's own clock reads it, `YYYY-MM-DD HH:MM`.
fn local_time(ms: i64) -> String {
    let secs = (ms / 1000) as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    unsafe { libc::localtime_r(&secs, &mut tm) };
    format!("{:04}-{:02}-{:02} {:02}:{:02}", tm.tm_year + 1900, tm.tm_mon + 1, tm.tm_mday, tm.tm_hour, tm.tm_min)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn write(path: &Path, lines: &[Value]) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut f = std::fs::File::create(path).unwrap();
        for l in lines {
            writeln!(f, "{l}").unwrap();
        }
    }

    /// The shapes Claude Code 2.x writes: a summary, your prompt, an assistant message split into
    /// text and tool_use entries, the tool result, a sidechain (sub-agent) line, a command wrapper.
    fn claude_lines(cwd: &str, session: &str, prompt: &str, at: &str) -> Vec<Value> {
        vec![
            json!({"type": "summary", "summary": "Fix the login bug", "leafUuid": "u4"}),
            json!({"type": "user", "uuid": "u0", "parentUuid": null, "isSidechain": false, "isMeta": true, "sessionId": session, "cwd": cwd, "gitBranch": "main", "timestamp": format!("{at}:00.000Z"), "message": {"role": "user", "content": "<local-command-caveat>Caveat: generated by a command</local-command-caveat>"}}),
            json!({"type": "user", "uuid": "u1", "parentUuid": null, "isSidechain": false, "userType": "external", "sessionId": session, "cwd": cwd, "gitBranch": "main", "version": "2.1.311", "timestamp": format!("{at}:01.000Z"), "message": {"role": "user", "content": prompt}}),
            json!({"type": "assistant", "uuid": "u2", "parentUuid": "u1", "isSidechain": false, "sessionId": session, "cwd": cwd, "gitBranch": "fix/login", "timestamp": format!("{at}:02.000Z"), "message": {"id": "msg_1", "role": "assistant", "model": "claude-x", "content": [{"type": "text", "text": "Looking at the login form."}]}}),
            json!({"type": "assistant", "uuid": "u3", "parentUuid": "u2", "isSidechain": false, "sessionId": session, "cwd": cwd, "gitBranch": "fix/login", "timestamp": format!("{at}:03.000Z"), "message": {"id": "msg_1", "role": "assistant", "content": [{"type": "tool_use", "id": "toolu_1", "name": "Bash", "input": {"command": "ls src"}}]}}),
            json!({"type": "user", "uuid": "u4", "parentUuid": "u3", "isSidechain": false, "sessionId": session, "cwd": cwd, "timestamp": format!("{at}:04.000Z"), "toolUseResult": {"stdout": "login.js"}, "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_1", "content": "login.js"}]}}),
            json!({"type": "assistant", "uuid": "s1", "isSidechain": true, "sessionId": session, "cwd": cwd, "timestamp": format!("{at}:05.000Z"), "message": {"id": "msg_side", "role": "assistant", "content": [{"type": "text", "text": "sub-agent words"}]}}),
            json!({"type": "assistant", "uuid": "u5", "parentUuid": "u4", "isSidechain": false, "sessionId": session, "cwd": cwd, "timestamp": format!("{at}:06.000Z"), "message": {"id": "msg_2", "role": "assistant", "content": [{"type": "text", "text": "Fixed it in login.js."}]}}),
        ]
    }

    #[test]
    fn rfc3339_reads_harness_timestamps() {
        assert_eq!(rfc3339_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(rfc3339_ms("2026-11-14T19:13:05.123Z"), Some(1_794_683_585_123));
        assert_eq!(rfc3339_ms("2026-11-14T20:13:05.123+01:00"), Some(1_794_683_585_123));
        assert_eq!(rfc3339_ms("not a time"), None);
    }

    #[test]
    fn claude_dir_names_match_claude_code() {
        assert_eq!(claude_project_dir("/Users/me/my repo.v2"), "-Users-me-my-repo-v2");
    }

    #[test]
    fn claude_list_reads_metadata_per_folder_newest_first() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("claude");
        let repo = dir.path().join("repo");
        std::fs::create_dir_all(repo.join("sub")).unwrap();
        let repo_s = canonical(repo.to_str().unwrap());
        let other = canonical(dir.path().to_str().unwrap()) + "/other";
        let projects = config.join("projects");
        write(&projects.join(claude_project_dir(&repo_s)).join("aaaa-1.jsonl"), &claude_lines(&repo_s, "aaaa-1", "fix the login bug", "2026-11-10T10:00"));
        write(&projects.join(claude_project_dir(&repo_s)).join("bbbb-2.jsonl"), &claude_lines(&repo_s, "bbbb-2", "add a test", "2026-11-12T10:00"));
        let sub = format!("{repo_s}/sub");
        write(&projects.join(claude_project_dir(&sub)).join("cccc-3.jsonl"), &claude_lines(&sub, "cccc-3", "in the subfolder", "2026-11-11T10:00"));
        write(&projects.join(claude_project_dir(&other)).join("dddd-4.jsonl"), &claude_lines(&other, "dddd-4", "elsewhere", "2026-11-13T10:00"));
        // A malformed line and an over-long one are skipped; an empty session (no prompt) is not listed.
        let mut lines = claude_lines(&repo_s, "eeee-5", "with junk", "2026-11-09T10:00");
        lines.insert(2, json!("x".repeat(LINE_CAP + 10)));
        write(&projects.join(claude_project_dir(&repo_s)).join("eeee-5.jsonl"), &lines);
        let path = projects.join(claude_project_dir(&repo_s)).join("eeee-5.jsonl");
        let mut text = std::fs::read_to_string(&path).unwrap();
        text.insert_str(0, "{not json\n");
        std::fs::write(&path, text).unwrap();
        write(&projects.join(claude_project_dir(&repo_s)).join("ffff-6.jsonl"), &[json!({"type": "summary", "summary": "nothing"})]);
        let before = snapshot(&config);
        let found = list("claude", &config, &[repo_s.clone()]);
        assert_eq!(found.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["bbbb-2", "cccc-3", "aaaa-1", "eeee-5"]);
        let a = found.iter().find(|s| s.id == "aaaa-1").unwrap();
        assert_eq!(a.first_prompt, "fix the login bug");
        assert_eq!(a.title.as_deref(), Some("Fix the login bug"));
        assert_eq!(a.branch.as_deref(), Some("fix/login"));
        assert_eq!(a.messages, 3, "your prompt and two assistant messages; tool results, meta and sidechain lines are not counted");
        assert_eq!(a.cwd, repo_s);
        assert_eq!(a.last_ms, rfc3339_ms("2026-11-10T10:00:06.000Z"));
        let e = found.iter().find(|s| s.id == "eeee-5").unwrap();
        assert_eq!(e.skipped_lines, 2, "the malformed and the over-long line");
        assert_eq!(e.first_prompt, "with junk");
        assert_eq!(snapshot(&config), before, "listing writes nothing");
    }

    /// Every file under `dir` with its size and modification time.
    fn snapshot(dir: &Path) -> Vec<(PathBuf, u64, std::time::SystemTime)> {
        let mut out = Vec::new();
        let mut stack = vec![dir.to_path_buf()];
        while let Some(d) = stack.pop() {
            for e in std::fs::read_dir(&d).unwrap() {
                let p = e.unwrap().path();
                let m = std::fs::metadata(&p).unwrap();
                if m.is_dir() { stack.push(p.clone()); }
                out.push((p, m.len(), m.modified().unwrap()));
            }
        }
        out.sort();
        out
    }

    #[test]
    fn a_big_transcript_is_read_only_up_to_the_cap() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = canonical(dir.path().to_str().unwrap());
        let path = dir.path().join("big.jsonl");
        let mut lines = claude_lines(&cwd, "big", "first prompt", "2026-11-10T10:00");
        let filler = json!({"type": "assistant", "isSidechain": false, "cwd": cwd, "timestamp": "2026-11-10T11:00:00.000Z", "message": {"id": "m", "role": "assistant", "content": [{"type": "text", "text": "y".repeat(200_000)}]}});
        let n = (SCAN_CAP / 200_000) as usize + 10;
        for i in 0..n {
            let mut f = filler.clone();
            f["message"]["id"] = json!(format!("m{i}"));
            lines.push(f);
        }
        write(&path, &lines);
        let s = claude_summary(&path).unwrap();
        assert!(s.capped && s.bytes > SCAN_CAP);
        assert!(s.messages < n, "only the first {SCAN_CAP} bytes are read");
        assert_eq!(s.first_prompt, "first prompt");
        // The chat reads only the file's end, and says earlier history is in the file.
        let h = claude_history(&path).unwrap();
        assert!(h.earlier);
    }

    #[test]
    fn claude_history_reads_turns_as_the_stream_is_read() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = canonical(dir.path().to_str().unwrap());
        let path = dir.path().join("s.jsonl");
        let mut lines = claude_lines(&cwd, "s", "fix the login bug", "2026-11-10T10:00");
        lines.extend(claude_lines(&cwd, "s", "now add a test", "2026-11-10T11:00").into_iter().skip(1));
        write(&path, &lines);
        let h = claude_history(&path).unwrap();
        assert_eq!(h.turns.len(), 2);
        assert!(!h.earlier);
        let t = &h.turns[0];
        assert_eq!(t.prompt, "fix the login bug");
        let kinds: Vec<&str> = t.items.iter().map(|(k, _)| *k).collect();
        assert_eq!(kinds, ["output", "tool", "tool_result", "tool_result", "output"]);
        assert_eq!(t.items[1].1["name"], "Bash");
        assert_eq!(t.items[3].1["output"], "login.js");
        assert!(!t.items.iter().any(|(_, p)| p.to_string().contains("sub-agent words")), "a sub-agent's side chain is not the conversation");
    }

    fn codex_lines(id: &str, cwd: &str, prompt: &str, at: &str) -> Vec<Value> {
        vec![
            json!({"timestamp": format!("{at}:00.000Z"), "type": "session_meta", "payload": {"id": id, "timestamp": format!("{at}:00.000Z"), "cwd": cwd, "originator": "codex_cli_rs", "cli_version": "0.162.1", "source": "cli", "instructions": null, "git": {"commit_hash": "abc", "branch": "feature/x", "repository_url": null}}}),
            json!({"timestamp": format!("{at}:00.100Z"), "type": "response_item", "payload": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "<environment_context>\n  <cwd>x</cwd>\n</environment_context>"}]}}),
            json!({"timestamp": format!("{at}:00.200Z"), "type": "turn_context", "payload": {"cwd": cwd, "approval_policy": "on-request", "model": "gpt-5"}}),
            json!({"timestamp": format!("{at}:01.000Z"), "type": "response_item", "payload": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": prompt}]}}),
            json!({"timestamp": format!("{at}:01.000Z"), "type": "event_msg", "payload": {"type": "user_message", "message": prompt, "images": [], "kind": "plain"}}),
            json!({"timestamp": format!("{at}:02.000Z"), "type": "response_item", "payload": {"type": "reasoning", "summary": [], "encrypted_content": "zz"}}),
            json!({"timestamp": format!("{at}:03.000Z"), "type": "response_item", "payload": {"type": "function_call", "name": "shell", "arguments": "{\"command\":[\"bash\",\"-lc\",\"ls\"],\"workdir\":\"x\"}", "call_id": "call_1"}}),
            json!({"timestamp": format!("{at}:04.000Z"), "type": "response_item", "payload": {"type": "function_call_output", "call_id": "call_1", "output": "{\"output\":\"a.txt\\n\",\"metadata\":{\"exit_code\":0,\"duration_seconds\":0.1}}"}}),
            json!({"timestamp": format!("{at}:05.000Z"), "type": "event_msg", "payload": {"type": "agent_message", "message": "Listed it."}}),
            json!({"timestamp": format!("{at}:05.000Z"), "type": "response_item", "payload": {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "Listed it."}]}}),
            json!({"timestamp": format!("{at}:06.000Z"), "type": "event_msg", "payload": {"type": "token_count", "info": null}}),
        ]
    }

    #[test]
    fn codex_list_filters_by_session_folder_and_reads_its_history() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("codex");
        let repo = canonical(dir.path().to_str().unwrap()) + "/repo";
        std::fs::create_dir_all(&repo).unwrap();
        let day = |d: &str| home.join("sessions/2026/11").join(d);
        write(&day("10").join("rollout-2026-11-10T10-00-00-0199aaaa-0000-7000-8000-000000000001.jsonl"), &codex_lines("0199aaaa-0000-7000-8000-000000000001", &repo, "explain the build", "2026-11-10T10:00"));
        write(&day("12").join("rollout-2026-11-12T10-00-00-0199aaaa-0000-7000-8000-000000000002.jsonl"), &codex_lines("0199aaaa-0000-7000-8000-000000000002", &repo, "speed it up", "2026-11-12T10:00"));
        write(&day("13").join("rollout-2026-11-13T10-00-00-0199aaaa-0000-7000-8000-000000000003.jsonl"), &codex_lines("0199aaaa-0000-7000-8000-000000000003", "/somewhere/else", "not here", "2026-11-13T10:00"));
        std::fs::write(day("13").join("rollout-broken.jsonl"), "{oops\n").unwrap();
        let before = snapshot(&home);
        let found = list("codex", &home, &[repo.clone()]);
        assert_eq!(found.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["0199aaaa-0000-7000-8000-000000000002", "0199aaaa-0000-7000-8000-000000000001"]);
        let s = &found[1];
        assert_eq!((s.first_prompt.as_str(), s.branch.as_deref(), s.messages), ("explain the build", Some("feature/x"), 2));
        assert_eq!(snapshot(&home), before, "listing writes nothing");
        let found = find("codex", &home, "0199aaaa-0000-7000-8000-000000000001").unwrap();
        let h = codex_history(&found.file).unwrap();
        assert_eq!(h.turns.len(), 1);
        let t = &h.turns[0];
        assert_eq!(t.prompt, "explain the build");
        assert_eq!(t.items.iter().map(|(k, _)| *k).collect::<Vec<_>>(), ["tool", "tool_result", "tool_result", "output"]);
        assert_eq!(t.items[0].1["summary"], "ls");
        assert_eq!(t.items[2].1["output"], "a.txt\n");
        assert_eq!(t.items[3].1["text"], "Listed it.");
        assert!(find("codex", &home, "../etc").is_err());
    }
}
