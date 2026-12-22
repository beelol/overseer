//! The commit message a merge back or a pull request proposes (standalone audit G6). Written
//! without a paid turn: from the agent's own final words about the run and the files that land,
//! in the repository's own subject style (Conventional Commits with or without scopes, or plain
//! sentences, capitalised or not). Never the task's prompt word for word. The owner edits it in
//! the merge dialog, or asks the agent for one (one short turn, only on their click).

use crate::daemon::Daemon;
use crate::git;
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::path::Path;

const SUBJECT_MAX: usize = 72;
const GENERIC_SCOPES: [&str; 12] = [
    "src", "lib", "app", "pkg", "packages", "crates", "internal", "cmd", "test", "tests", "spec",
    "docs",
];
/// What `git log` shows of a repository's subjects.
#[derive(Debug, Clone, PartialEq)]
pub struct Style {
    pub conventional: bool,
    pub scopes: bool,
    pub lowercase: bool,
    /// Scopes the repository already uses, most used first.
    pub known_scopes: Vec<String>,
}

impl Style {
    pub fn name(&self) -> &'static str {
        match (self.conventional, self.scopes) {
            (true, true) => "conventional-scoped",
            (true, false) => "conventional",
            _ => "plain",
        }
    }
}

/// `type(scope)!: description` split up, when a subject is a Conventional Commit.
fn conventional(subject: &str) -> Option<(String, Option<String>, String)> {
    let colon = subject.find(": ")?;
    let head = &subject[..colon];
    let desc = subject[colon + 2..].trim().to_string();
    let head = head.strip_suffix('!').unwrap_or(head);
    let (kind, scope) = match head.find('(') {
        Some(open) if head.ends_with(')') => (
            &head[..open],
            Some(head[open + 1..head.len() - 1].to_string()),
        ),
        Some(_) => return None,
        None => (head, None),
    };
    (!kind.is_empty()
        && kind.len() <= 12
        && kind.chars().all(|c| c.is_ascii_lowercase())
        && !desc.is_empty())
    .then(|| (kind.to_string(), scope.filter(|s| !s.is_empty()), desc))
}

/// The style of a repository's recent subjects (merge commits left out by the caller).
pub fn detect_style(subjects: &[String]) -> Style {
    let subjects: Vec<&str> = subjects
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && !s.starts_with("Merge "))
        .collect();
    let parsed: Vec<_> = subjects.iter().filter_map(|s| conventional(s)).collect();
    let conventional = !subjects.is_empty()
        && parsed.len() * 2 >= subjects.len()
        && (parsed.len() >= 2 || subjects.len() == 1);
    let scoped = parsed.iter().filter(|p| p.1.is_some()).count();
    let mut counts: Vec<(String, usize)> = Vec::new();
    for scope in parsed.iter().filter_map(|p| p.1.clone()) {
        match counts.iter_mut().find(|c| c.0 == scope) {
            Some(c) => c.1 += 1,
            None => counts.push((scope, 1)),
        }
    }
    counts.sort_by(|a, b| b.1.cmp(&a.1));
    let descs: Vec<&str> = if conventional {
        parsed.iter().map(|p| p.2.as_str()).collect()
    } else {
        subjects.clone()
    };
    let lower = descs
        .iter()
        .filter(|d| d.chars().next().is_some_and(|c| c.is_lowercase()))
        .count();
    let upper = descs
        .iter()
        .filter(|d| d.chars().next().is_some_and(|c| c.is_uppercase()))
        .count();
    Style {
        conventional,
        scopes: conventional && scoped * 2 >= parsed.len() && scoped > 0,
        lowercase: if conventional {
            lower >= upper
        } else {
            lower > upper
        },
        known_scopes: counts.into_iter().map(|c| c.0).collect(),
    }
}

/// One changed file and its line counts.
#[derive(Debug, Clone)]
pub struct FileStat {
    pub status: String,
    pub path: String,
    pub added: u64,
    pub removed: u64,
}

const PAST: [(&str, &str); 40] = [
    ("added", "add"),
    ("fixed", "fix"),
    ("created", "create"),
    ("updated", "update"),
    ("implemented", "implement"),
    ("removed", "remove"),
    ("refactored", "refactor"),
    ("renamed", "rename"),
    ("moved", "move"),
    ("wrote", "write"),
    ("made", "make"),
    ("changed", "change"),
    ("replaced", "replace"),
    ("introduced", "introduce"),
    ("improved", "improve"),
    ("deleted", "delete"),
    ("extracted", "extract"),
    ("simplified", "simplify"),
    ("cleaned", "clean"),
    ("documented", "document"),
    ("adjusted", "adjust"),
    ("wired", "wire"),
    ("built", "build"),
    ("handled", "handle"),
    ("corrected", "correct"),
    ("resolved", "resolve"),
    ("converted", "convert"),
    ("split", "split"),
    ("bumped", "bump"),
    ("upgraded", "upgrade"),
    ("enabled", "enable"),
    ("disabled", "disable"),
    ("restored", "restore"),
    ("set", "set"),
    ("tested", "test"),
    ("covered", "cover"),
    ("reworked", "rework"),
    ("migrated", "migrate"),
    ("prevented", "prevent"),
    ("supported", "support"),
];
const THIRD: [(&str, &str); 8] = [
    ("adds", "add"),
    ("fixes", "fix"),
    ("creates", "create"),
    ("updates", "update"),
    ("implements", "implement"),
    ("removes", "remove"),
    ("introduces", "introduce"),
    ("makes", "make"),
];
/// Opening words an agent's summary often starts with, dropped before the first verb.
const LEAD_INS: [&str; 22] = [
    "done!",
    "done.",
    "done:",
    "done —",
    "done -",
    "done,",
    "done",
    "summary:",
    "all done.",
    "all done!",
    "great!",
    "perfect!",
    "finished.",
    "finished:",
    "i've",
    "i have",
    "i",
    "we've",
    "we have",
    "we",
    "this change",
    "successfully",
];

fn strip_markdown(line: &str) -> String {
    let mut l = line.trim().trim_start_matches('#').trim().to_string();
    for p in ["- ", "* ", "• "] {
        if let Some(rest) = l.strip_prefix(p) {
            l = rest.to_string();
        }
    }
    l.replace("**", "").replace("__", "")
}

/// The summary's first sentence and the rest (each a list of lines), cleaned of Markdown.
fn sentences(summary: &str) -> (String, String) {
    let text: Vec<String> = summary.lines().map(strip_markdown).collect();
    let joined = text
        .iter()
        .skip_while(|l| l.is_empty())
        .cloned()
        .collect::<Vec<_>>()
        .join("\n");
    // A sentence ends at ". ", "! ", "? " or the end of a line; "src/server.js" does not end one.
    let bytes: Vec<char> = joined.chars().collect();
    let mut end = bytes.len();
    for (i, c) in bytes.iter().enumerate() {
        if *c == '\n'
            || (matches!(c, '.' | '!' | '?') && bytes.get(i + 1).is_none_or(|n| n.is_whitespace()))
        {
            end = i;
            break;
        }
    }
    let first: String = bytes[..end].iter().collect();
    let rest: String = bytes
        .get(end + 1..)
        .map(|r| r.iter().collect())
        .unwrap_or_default();
    (first.trim().to_string(), rest.trim().to_string())
}

fn imperative(words: &mut Vec<String>) {
    let mut guard = 0;
    while let Some(first) = words.first() {
        let lower = first.to_lowercase();
        let two = words
            .get(1)
            .map(|w| format!("{lower} {}", w.to_lowercase()));
        if LEAD_INS.iter().any(|l| two.as_deref() == Some(*l)) {
            words.drain(..2);
        } else if LEAD_INS.contains(&lower.as_str()) || lower == "—" || lower == "-" || lower == ":"
        {
            words.remove(0);
        } else {
            break;
        }
        guard += 1;
        if guard > 6 {
            break;
        }
    }
    if let Some(first) = words.first_mut() {
        let lower = first.to_lowercase();
        if let Some((_, base)) = PAST.iter().chain(THIRD.iter()).find(|(p, _)| *p == lower) {
            *first = base.to_string();
        }
    }
}

fn set_case(text: &str, lowercase: bool) -> String {
    let mut chars = text.chars();
    match chars.next() {
        // Leave a word such as "API" or "README" as it is.
        Some(c)
            if lowercase
                && !text
                    .split_whitespace()
                    .next()
                    .is_some_and(|w| w.len() > 1 && w.chars().all(|c| !c.is_lowercase())) =>
        {
            c.to_lowercase().chain(chars).collect()
        }
        Some(c) if !lowercase => c.to_uppercase().chain(chars).collect(),
        _ => text.to_string(),
    }
}

fn clip(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut out = String::new();
    for w in text.split_whitespace() {
        if out.chars().count() + w.chars().count() + 1 > max {
            break;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(w);
    }
    if out.is_empty() {
        text.chars().take(max).collect()
    } else {
        out.trim_end_matches([',', ';', ':']).to_string()
    }
}

fn normalized(text: &str) -> String {
    text.to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric() || c.is_whitespace())
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn is_doc(p: &str) -> bool {
    let l = p.to_lowercase();
    l.ends_with(".md") || l.ends_with(".rst") || l.starts_with("docs/")
}
fn is_test(p: &str) -> bool {
    let l = p.to_lowercase();
    l.split('/')
        .any(|c| matches!(c, "test" | "tests" | "__tests__" | "spec"))
        || l.contains(".test.")
        || l.contains(".spec.")
        || l.contains("_test.")
}

/// The scope from where the files are: a scope the repository already uses that names one of the
/// folders, else the first folder that says something ("src/auth/x.ts" → "auth").
fn scope_for(files: &[FileStat], style: &Style) -> Option<String> {
    let dirs: Vec<Vec<&str>> = files
        .iter()
        .map(|f| f.path.split('/').collect::<Vec<_>>())
        .collect();
    let first = dirs.first()?;
    let common: Vec<&str> = (0..first.len().saturating_sub(1))
        .take_while(|i| dirs.iter().all(|d| d.len() > i + 1 && d[*i] == first[*i]))
        .map(|i| first[i])
        .collect();
    if let Some(known) = style
        .known_scopes
        .iter()
        .find(|s| common.iter().any(|c| c.eq_ignore_ascii_case(s)))
    {
        return Some(known.clone());
    }
    if let Some(dir) = common
        .iter()
        .rev()
        .find(|c| !GENERIC_SCOPES.contains(&c.to_lowercase().as_str()))
    {
        return Some(dir.to_lowercase());
    }
    if files.len() == 1 {
        let name = first.last()?;
        let stem = name.split('.').next().unwrap_or(name);
        if !stem.is_empty() {
            return Some(stem.to_lowercase());
        }
    }
    None
}

fn kind_for(verb: &str, files: &[FileStat]) -> &'static str {
    if !files.is_empty() && files.iter().all(|f| is_doc(&f.path)) {
        return "docs";
    }
    if !files.is_empty() && files.iter().all(|f| is_test(&f.path)) {
        return "test";
    }
    match verb {
        "fix" | "correct" | "repair" | "resolve" | "handle" | "prevent" | "restore" => "fix",
        "refactor" | "rename" | "move" | "extract" | "simplify" | "clean" | "split" | "rework" => {
            "refactor"
        }
        "document" => "docs",
        "test" | "cover" => "test",
        "bump" | "upgrade" | "migrate" => "chore",
        _ => "feat",
    }
}

/// A subject from the files alone, when the agent left no usable words.
fn from_files(files: &[FileStat]) -> String {
    let all = |s: &str| !files.is_empty() && files.iter().all(|f| f.status == s);
    let verb = if all("A") {
        "Add"
    } else if all("D") {
        "Remove"
    } else {
        "Update"
    };
    match files {
        [] => "Update the working tree".into(),
        [one] => format!("{verb} {}", one.path),
        many => {
            let first: Vec<&str> = many[0].path.split('/').collect();
            let common: Vec<&str> = (0..first.len().saturating_sub(1))
                .take_while(|i| {
                    many.iter().all(|f| {
                        f.path.split('/').nth(*i) == Some(first[*i])
                            && f.path.split('/').count() > i + 1
                    })
                })
                .map(|i| first[i])
                .collect();
            if common.is_empty() {
                format!("{verb} {} files", many.len())
            } else {
                format!("{verb} {} files in {}", many.len(), common.join("/"))
            }
        }
    }
}

fn wrap(text: &str, width: usize) -> String {
    let mut out = Vec::new();
    for para in text.lines() {
        let indent = if para.starts_with("- ") || para.starts_with("* ") {
            "  "
        } else {
            ""
        };
        let mut line = String::new();
        for w in para.split_whitespace() {
            if !line.is_empty() && line.chars().count() + w.chars().count() + 1 > width {
                out.push(line);
                line = indent.to_string();
            }
            if !line.trim().is_empty() {
                line.push(' ');
            }
            line.push_str(w);
        }
        out.push(line);
    }
    out.join("\n")
}

/// The agent's summary as commit-message prose: code blocks and tables left out, links read as
/// their words, backticks dropped and the worktree's own absolute path made relative to the
/// repository (a commit on main never names the agent's private folder).
pub fn clean_summary(summary: &str, worktree: &str) -> String {
    let link = regex::Regex::new(r"\[([^\]]+)\]\([^)]*\)").unwrap();
    let root = worktree.trim_end_matches('/');
    let mut out: Vec<String> = Vec::new();
    let mut fenced = false;
    for line in summary.lines() {
        let t = line.trim_start();
        if t.starts_with("```") || t.starts_with("~~~") {
            fenced = !fenced;
            continue;
        }
        if fenced || t.starts_with('|') {
            continue;
        }
        let mut l = link.replace_all(line, "$1").replace('`', "");
        if !root.is_empty() {
            l = l.replace(&format!("{root}/"), "").replace(root, ".");
        }
        if l.trim().is_empty() && out.last().is_none_or(|p| p.trim().is_empty()) {
            continue;
        }
        out.push(l.trim_end().to_string());
    }
    out.join("\n").trim().to_string()
}

/// The proposed message: (subject, body).
pub fn propose(
    summary: Option<&str>,
    prompts: &[&str],
    files: &[FileStat],
    style: &Style,
) -> (String, String) {
    let banned: Vec<String> = prompts
        .iter()
        .map(|p| normalized(p))
        .filter(|p| !p.is_empty())
        .collect();
    let useless_desc = |d: &str| {
        d.split_whitespace().count() < 2
            || banned.contains(&normalized(d))
            || ["done", "finished", "all set", "complete"].contains(&normalized(d).as_str())
    };
    // The first sentence that says something ("Done!" alone does not); the rest is the body.
    let (mut desc, mut rest) = (String::new(), summary.unwrap_or_default().to_string());
    for _ in 0..3 {
        let (first, after) = sentences(&rest);
        let mut words: Vec<String> = first.split_whitespace().map(str::to_string).collect();
        imperative(&mut words);
        desc = words
            .join(" ")
            .trim_end_matches(['.', '!', ':', ';', ','])
            .trim()
            .to_string();
        rest = after;
        if !useless_desc(&desc) || rest.is_empty() {
            break;
        }
    }
    let useless = useless_desc(&desc);
    let from_summary = !useless;
    if useless {
        desc = from_files(files);
    }
    let verb = desc.split_whitespace().next().unwrap_or("").to_lowercase();
    let subject = if style.conventional {
        let kind = kind_for(&verb, files);
        // "fix(x): fix the crash" says it twice.
        if (kind == "fix" && verb == "fix") || (kind == "docs" && verb == "document") {
            let trimmed: String = desc
                .split_whitespace()
                .skip(1)
                .collect::<Vec<_>>()
                .join(" ");
            if trimmed.split_whitespace().count() >= 2 {
                desc = trimmed;
            }
        }
        let scope = if style.scopes {
            scope_for(files, style)
        } else {
            None
        };
        let head = match scope {
            Some(s) => format!("{kind}({s}): "),
            None => format!("{kind}: "),
        };
        format!(
            "{head}{}",
            clip(
                &set_case(&desc, style.lowercase),
                SUBJECT_MAX.saturating_sub(head.chars().count())
            )
        )
    } else {
        clip(&set_case(&desc, style.lowercase), SUBJECT_MAX)
    };
    // Last guard: never a prompt word for word.
    let subject = if banned.contains(&normalized(&subject)) {
        clip(&from_files(files), SUBJECT_MAX)
    } else {
        subject
    };
    let mut body = if from_summary {
        rest.lines()
            .map(|l| l.trim_end())
            .collect::<Vec<_>>()
            .join("\n")
            .trim()
            .to_string()
    } else {
        String::new()
    };
    if body.is_empty() {
        body = files
            .iter()
            .take(15)
            .map(|f| format!("- {} (+{} -{})", f.path, f.added, f.removed))
            .collect::<Vec<_>>()
            .join("\n");
        if files.len() > 15 {
            body.push_str(&format!("\n- … and {} more", files.len() - 15));
        }
    }
    let body: String = wrap(&body, SUBJECT_MAX).chars().take(4000).collect();
    (subject, body)
}

/// A commit message the agent wrote in its reply: code fences and quotes dropped, the first line
/// the subject.
pub fn parse_reply(reply: &str) -> Option<(String, String)> {
    let lines: Vec<&str> = reply
        .lines()
        .filter(|l| !l.trim_start().starts_with("```"))
        .collect();
    let mut it = lines
        .iter()
        .map(|l| l.trim_end())
        .skip_while(|l| l.trim().is_empty());
    let subject = it
        .next()?
        .trim()
        .trim_matches('"')
        .trim_matches('`')
        .trim()
        .to_string();
    if subject.is_empty() {
        return None;
    }
    let body = it.collect::<Vec<_>>().join("\n").trim().to_string();
    Some((subject.chars().take(200).collect(), body))
}

pub fn join(subject: &str, body: &str) -> String {
    if body.trim().is_empty() {
        subject.trim().to_string()
    } else {
        format!("{}\n\n{}", subject.trim(), body.trim())
    }
}

/// The merge strategy the owner asked for, or None for an unknown word.
pub fn strategy(word: Option<&str>) -> Result<Option<&'static str>> {
    match word {
        None | Some("") => Ok(None),
        Some("squash") => Ok(Some("squash")),
        Some("merge") => Ok(Some("merge")),
        Some("rebase") => Ok(Some("rebase")),
        Some(other) => Err(anyhow!(
            "Unknown merge strategy {other:?}: use squash, merge or rebase."
        )),
    }
}

fn repository_style(repo: &Path, target: &str) -> Style {
    let subjects: Vec<String> = git::git(
        repo,
        &["log", "-n", "40", "--no-merges", "--format=%s", target],
    )
    .unwrap_or_default()
    .lines()
    .map(str::to_string)
    .collect();
    detect_style(&subjects)
}

/// Only file metadata goes into an Open PR suggestion. A summary may quote private instructions.
pub(crate) fn publication_title(repo: &Path, target: &str, changes: &[git::Change]) -> String {
    let style = repository_style(repo, target);
    let files = changes
        .iter()
        .map(|file| FileStat {
            status: file.status.clone(),
            path: file.path.clone(),
            added: 0,
            removed: 0,
        })
        .collect::<Vec<_>>();
    let (subject, _) = propose(None, &[], &files, &style);
    subject.replace(['\n', '\r'], " ")
}

impl Daemon {
    /// The repository's remembered strategy (Squash until the owner picks another).
    pub(crate) fn merge_strategy(&self, repo: &str) -> String {
        let store = self.store.lock().unwrap();
        store
            .conn
            .query_row(
                "SELECT value FROM meta WHERE key=?1",
                [format!("merge_strategy:{repo}")],
                |r| r.get::<_, String>(0),
            )
            .ok()
            .filter(|s| ["squash", "merge", "rebase"].contains(&s.as_str()))
            .unwrap_or_else(|| "squash".into())
    }

    pub(crate) fn remember_merge_strategy(&self, repo: &str, strategy: &str) -> Result<()> {
        self.store.lock().unwrap().conn.execute("INSERT INTO meta(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [format!("merge_strategy:{repo}"), strategy.to_string()])?;
        Ok(())
    }

    /// The last thing the agent said (after `after_seq` when given).
    fn last_assistant_text(&self, run_id: &str, after_seq: i64) -> Option<String> {
        let store = self.store.lock().unwrap();
        let mut stmt = store.conn.prepare("SELECT payload FROM events WHERE run_id=?1 AND kind='output' AND seq>?2 ORDER BY seq DESC LIMIT 2000").ok()?;
        let rows = stmt
            .query_map(rusqlite::params![run_id, after_seq], |r| {
                r.get::<_, String>(0)
            })
            .ok()?;
        for payload in rows.flatten() {
            let Ok(v) = serde_json::from_str::<Value>(&payload) else {
                continue;
            };
            if v["role"] == "assistant" {
                if let Some(t) = v["text"].as_str().filter(|t| !t.trim().is_empty()) {
                    return Some(t.chars().take(8192).collect());
                }
            }
        }
        None
    }

    /// The files that land and their line counts, against where the branch left `target`.
    fn landing_stats(&self, ws: &Path, target: &str) -> Vec<FileStat> {
        let Some(base) = git::merge_base(ws, target, "HEAD") else {
            return Vec::new();
        };
        let Ok(trees) = git::capture_trees(ws, &crate::paths::data_dir().join("tmp")) else {
            return Vec::new();
        };
        let changes = git::diff_trees(ws, &base, &trees.worktree_tree).unwrap_or_default();
        let numstat = git::git(
            ws,
            &[
                "diff",
                "--numstat",
                "--no-renames",
                &base,
                &trees.worktree_tree,
            ],
        )
        .unwrap_or_default();
        changes
            .into_iter()
            .map(|c| {
                let line = numstat
                    .lines()
                    .find(|l| l.split('\t').nth(2) == Some(c.path.as_str()));
                let n = |i: usize| {
                    line.and_then(|l| l.split('\t').nth(i))
                        .and_then(|x| x.parse::<u64>().ok())
                        .unwrap_or(0)
                };
                FileStat {
                    added: n(0),
                    removed: n(1),
                    status: c.status,
                    path: c.path,
                }
            })
            .collect()
    }

    /// `workspace.merge_message`: the proposed commit message for a worktree's work. With
    /// `after_seq` (from `workspace.merge_message_ask`), the agent's own reply instead.
    pub fn merge_message(&self, workspace_id: &str, after_seq: Option<i64>) -> Result<Value> {
        let ws = self.workspace(workspace_id)?;
        let (task, root) = {
            let store = self.store.lock().unwrap();
            let task = store
                .tasks()?
                .into_iter()
                .find(|t| t.workspace_id == ws.id)
                .ok_or_else(|| anyhow!("no task for this workspace"))?;
            let root = store
                .runs()?
                .into_iter()
                .find(|r| r.workspace_id == ws.id && r.parent_run_id.is_none());
            (task, root)
        };
        let path = Path::new(&ws.path);
        let repo = Path::new(&task.repo_root);
        let target = self
            .merge_target(repo, task.target_ref.as_deref())
            .unwrap_or_else(|| "HEAD".into());
        let style = repository_style(repo, &target);
        let files = self.landing_stats(path, &target);
        let can_ask = root.as_ref().is_some_and(|r| r.harness != "generic");
        if let (Some(after), Some(run)) = (after_seq, root.as_ref()) {
            if let Some((subject, body)) = self
                .last_assistant_text(&run.id, after)
                .as_deref()
                .and_then(parse_reply)
            {
                return Ok(
                    json!({"subject": subject, "body": body, "message": join(&subject, &body), "style": style.name(), "source": "agent", "can_ask": can_ask, "strategy": self.merge_strategy(&task.repo_root)}),
                );
            }
        }
        let summary = root
            .as_ref()
            .and_then(|r| self.last_assistant_text(&r.id, 0))
            .map(|s| clean_summary(&s, &ws.path));
        let title = root.as_ref().map(|r| r.title.clone()).unwrap_or_default();
        let (subject, body) = propose(
            summary.as_deref(),
            &[task.prompt.as_str(), task.title.as_str(), title.as_str()],
            &files,
            &style,
        );
        Ok(
            json!({"subject": subject, "body": body, "message": join(&subject, &body), "style": style.name(), "source": if summary.is_some() { "summary" } else { "files" }, "can_ask": can_ask, "strategy": self.merge_strategy(&task.repo_root)}),
        )
    }

    /// `workspace.merge_message_ask`: one short turn asking the agent for the commit message (only
    /// on the owner's click). The reply is read with `workspace.merge_message` and `after_seq`.
    pub fn merge_message_ask(self: &std::sync::Arc<Self>, workspace_id: &str) -> Result<Value> {
        let ws = self.workspace(workspace_id)?;
        let run = {
            let store = self.store.lock().unwrap();
            store
                .runs()?
                .into_iter()
                .find(|r| r.workspace_id == ws.id && r.parent_run_id.is_none())
                .ok_or_else(|| anyhow!("no agent for this workspace"))?
        };
        if run.harness == "generic" {
            anyhow::bail!("This agent is a program, not a model; it cannot write a commit message. Edit the proposed one instead.");
        }
        let task = self
            .store
            .lock()
            .unwrap()
            .tasks()?
            .into_iter()
            .find(|t| t.workspace_id == ws.id)
            .ok_or_else(|| anyhow!("no task for this workspace"))?;
        let target = self
            .merge_target(Path::new(&task.repo_root), task.target_ref.as_deref())
            .unwrap_or_else(|| "main".into());
        let after: i64 = self.store.lock().unwrap().conn.query_row(
            "SELECT COALESCE(MAX(seq),0) FROM events",
            [],
            |r| r.get(0),
        )?;
        let prompt = format!(
            "Write the commit message for the work in this branch, to be merged into {target}. Follow the style of `git log -n 20 --format=%s {target}`. \
             Reply with only the message: a subject line of at most 72 characters, a blank line, then a short body saying what changed and why. \
             Do not change any file, do not run git commit, and do not repeat the task's wording as the subject."
        );
        let turn = self.start_turn(&run.id, &prompt, true, &crate::daemon::TurnOpts::default())?;
        Ok(json!({"run_id": run.id, "turn": turn, "after_seq": after}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(list: &[&str]) -> Vec<String> {
        list.iter().map(|x| x.to_string()).collect()
    }
    fn f(status: &str, path: &str, a: u64, d: u64) -> FileStat {
        FileStat {
            status: status.into(),
            path: path.into(),
            added: a,
            removed: d,
        }
    }

    #[test]
    fn detects_conventional_scoped_lowercase() {
        let st = detect_style(&s(&[
            "fix(auth): refresh tokens once",
            "feat(server): add a ping route",
            "test(ui): cover the merge dialog",
            "Merge pull request #4 from x/y",
            "docs: say how to run",
        ]));
        assert!(st.conventional && st.scopes && st.lowercase, "{st:?}");
        assert_eq!(st.name(), "conventional-scoped");
        assert_eq!(st.known_scopes[0], "auth");
    }

    #[test]
    fn detects_plain_capitalised() {
        let st = detect_style(&s(&[
            "Add server",
            "Fix the login page",
            "fixture base",
            "Update README",
        ]));
        assert!(!st.conventional && !st.lowercase, "{st:?}");
        assert_eq!(st.name(), "plain");
        let st = detect_style(&s(&["add server", "fix login"]));
        assert!(!st.conventional && st.lowercase);
    }

    #[test]
    fn subject_from_the_summary_in_conventional_style_with_a_scope_from_the_files() {
        let st = detect_style(&s(&[
            "fix(auth): refresh tokens once",
            "feat(server): add a ping route",
        ]));
        let files = [
            f("M", "src/server/routes.js", 5, 0),
            f("A", "src/server/health.js", 12, 0),
        ];
        let (subject, body) = propose(Some("I added a /health route that returns 200 ok. It is wired into routes.js.\n\nTests pass."), &["Add a /health route to src/server.js that returns 200 ok"], &files, &st);
        assert_eq!(
            subject,
            "feat(server): add a /health route that returns 200 ok"
        );
        assert_eq!(body, "It is wired into routes.js.\n\nTests pass.");
    }

    #[test]
    fn a_fix_says_fix_once() {
        let st = detect_style(&s(&["fix: a", "feat: b"]));
        let (subject, _) = propose(
            Some("Fixed the crash when the config file is empty."),
            &[],
            &[f("M", "src/config.rs", 3, 1)],
            &st,
        );
        assert_eq!(subject, "fix: the crash when the config file is empty");
    }

    #[test]
    fn never_the_prompt_word_for_word() {
        let st = detect_style(&s(&["Add server"]));
        let prompt = "Add a /health route to src/server.js that returns 200 ok";
        // The agent's summary only echoes the prompt: the subject comes from the files instead.
        let files = [f("M", "src/server.js", 4, 0)];
        let (subject, body) = propose(Some(&format!("{prompt}.")), &[prompt], &files, &st);
        assert_ne!(normalized(&subject), normalized(prompt));
        assert_eq!(subject, "Update src/server.js");
        assert_eq!(body, "- src/server.js (+4 -0)");
        // No summary at all: never the prompt either.
        let (subject, _) = propose(None, &[prompt], &files, &st);
        assert_eq!(subject, "Update src/server.js");
    }

    #[test]
    fn subject_from_the_diffstat_when_there_is_no_summary() {
        let st = detect_style(&s(&["feat(ui): x", "fix(ui): y"]));
        let files = [
            f("A", "data/features.js", 2, 0),
            f("A", "data/more.js", 1, 0),
        ];
        let (subject, body) = propose(None, &[], &files, &st);
        assert_eq!(subject, "feat(data): add 2 files in data");
        assert_eq!(body, "- data/features.js (+2 -0)\n- data/more.js (+1 -0)");
    }

    #[test]
    fn plain_style_capitalises_and_clips_at_72() {
        let st = detect_style(&s(&["Add server", "Fix login"]));
        let long = "Done! I've implemented the very long and detailed change that touches the retry policy and the backoff and the jitter and also the logging of every attempt.";
        let (subject, _) = propose(Some(long), &[], &[], &st);
        assert!(subject.starts_with("Implement the very long"), "{subject}");
        assert!(subject.chars().count() <= 72, "{subject}");
        assert!(!subject.ends_with(' ') && !subject.ends_with(','));
    }

    #[test]
    fn docs_only_and_tests_only() {
        let st = detect_style(&s(&["feat: a", "fix: b"]));
        assert!(propose(
            Some("Updated the install steps in the README."),
            &[],
            &[f("M", "README.md", 3, 1)],
            &st
        )
        .0
        .starts_with("docs: "));
        assert!(propose(
            Some("Added a test for the parser."),
            &[],
            &[f("A", "tests/parser.rs", 30, 0)],
            &st
        )
        .0
        .starts_with("test: "));
    }

    #[test]
    fn the_agents_reply_is_read_as_a_message() {
        let (s1, b1) = parse_reply(
            "```\nfeat(api): add the health route\n\nReturns 200 for load balancers.\n```",
        )
        .unwrap();
        assert_eq!(
            (s1.as_str(), b1.as_str()),
            (
                "feat(api): add the health route",
                "Returns 200 for load balancers."
            )
        );
        assert!(parse_reply("   \n").is_none());
    }

    #[test]
    fn the_summary_reads_as_prose_without_code_tables_links_or_the_worktree_path() {
        let wt = "/private/tmp/home/worktrees/my-app-41f9/agents-health";
        let summary = format!("Done: sessions refresh once\n\nExpired sessions now go through a single `SessionRefreshCoordinator`.\n\n| Case | Before |\n|---|---|\n| 3 tabs | 3 calls |\n\n```ts\nconst token = await refresh();\n```\n\nFull path for reference: {wt}/src/auth/coordinator.ts — see the [refresh token spec](https://example.test/rfc).");
        let clean = clean_summary(&summary, wt);
        assert!(!clean.contains(wt) && !clean.contains("/private/"), "{clean}");
        assert!(!clean.contains('|') && !clean.contains("const token") && !clean.contains('`') && !clean.contains("https://"), "{clean}");
        assert!(clean.contains("src/auth/coordinator.ts — see the refresh token spec."), "{clean}");
        assert!(!clean.contains("\n\n\n"), "{clean}");
        let (subject, body) = propose(Some(&clean), &["Add a /health route"], &[f("A", "src/auth/coordinator.ts", 30, 0)], &detect_style(&s(&["Add server"])));
        assert_eq!(subject, "Sessions refresh once");
        assert!(body.starts_with("Expired sessions now go through a single SessionRefreshCoordinator"), "{body}");
    }

    #[test]
    fn strategies() {
        assert_eq!(strategy(Some("squash")).unwrap(), Some("squash"));
        assert_eq!(strategy(None).unwrap(), None);
        assert!(strategy(Some("octopus")).is_err());
    }
}
