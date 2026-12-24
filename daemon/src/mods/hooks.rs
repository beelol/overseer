//! Mods v2 hooks (docs/rfcs/mods-hooks.md): the daemon calls a mod at fixed moments of an agent's
//! lifecycle, and each call carries out the manifest's deterministic steps. No model decides what a
//! mod does. Every call is recorded in `mod_hook_calls`; a failing, slow or refused step is skipped
//! for that call and reported, and never blocks or breaks the turn.
use super::{error, library::Bundle};
use crate::{daemon::{now, Daemon}, paths, store::Store};
use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::{Path, PathBuf}, sync::{Arc, Mutex, Weak}};

/// Every hook, in the order the RFC's table lists them.
pub const HOOKS: &[&str] = &[
    "before_launch", "session_start", "before_message", "turn",
    "tool_result", "file_edited", "agent_end", "permission_request",
];
/// Hooks the daemon calls while it prepares a launch or a message: their steps can change it.
const LAUNCH: &[&str] = &["before_launch", "session_start"];
const TEXT: &[&str] = &["session_start", "before_message", "turn"];
pub const HARNESSES: &[&str] = &["claude", "codex", "codex-app", "opencode", "opencode-serve", "generic"];
const ACTIONS: &[&str] = &["add_args", "set_env", "write_file", "add_text", "run", "git_hook"];
/// The git hooks a `git_hook` step can check. Each can only let the git operation go ahead or
/// refuse it with a reason.
pub const GIT_HOOKS: &[&str] = &["commit-msg", "prepare-commit-msg", "pre-commit", "pre-push", "reference-transaction"];
/// Every hook git runs: a run's hook folder dispatches each of them, so the repository's own
/// hooks (husky and the like) still run, after the mod's check where there is one.
pub const ALL_GIT_HOOKS: &[&str] = &[
    "applypatch-msg", "pre-applypatch", "post-applypatch", "pre-commit", "pre-merge-commit",
    "prepare-commit-msg", "commit-msg", "post-commit", "pre-rebase", "post-checkout", "post-merge",
    "pre-push", "pre-receive", "update", "proc-receive", "post-receive", "post-update",
    "reference-transaction", "push-to-checkout", "pre-auto-gc", "post-rewrite", "sendemail-validate",
    "fsmonitor-watchman", "p4-changelist", "p4-prepare-changelist", "p4-post-changelist", "p4-pre-submit",
    "post-index-change",
];
const MAX_STEPS: usize = 64;
const MAX_TIMEOUT_MS: u64 = 10_000;
const DEFAULT_TIMEOUT_MS: u64 = 2_000;
const MAX_OUTPUT: usize = 256 * 1024;
const DEFAULT_OUTPUT: usize = 64 * 1024;
/// What an observed hook's input carries of a tool result or message, at most.
const INPUT_TEXT: usize = 64 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize, Default)]
#[serde(deny_unknown_fields)]
pub struct Step {
    pub action: String,
    /// Harnesses this step applies to; empty means every harness.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub harness: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub env: BTreeMap<String, String>,
    /// A file of the mod: what `write_file` copies, what `add_text` adds, what `run` runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    /// `write_file`: the file's name in the run's private mods folder (`${file:NAME}`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// `add_text`: inline text instead of a file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// `add_text`: "system" (the harness's system prompt where it has one) or "message".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    /// `add_text`: "style" makes the text this turn's one prose style. Of several style mods only
    /// the most specific switch applies, and the others sit out (as schema 1 `[style]` mods do).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot: Option<String>,
    /// `run`: absent for a pinned executable, "sh" for a POSIX shell script, or (schema 3) a
    /// program inside a source: `{ source = "node", file = "bin/node" }`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interpreter: Option<Interpreter>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_limit: Option<usize>,
    /// `git_hook`: which git hook of the agent's git commands runs this step's program.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git_hook: Option<String>,
    /// Schema 3: the source `file` or `dir` comes from; absent means the mod's own repository.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    /// Schema 3 `add_skills`: the folder holding `<name>/SKILL.md` skill folders.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dir: Option<String>,
    /// Schema 3 `add_skills`: only these skills.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub only: Vec<String>,
    /// Schema 3 `run` at `tool_result`: "raw" gives the program the tool's output itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stdin: Option<String>,
    /// Schema 3 `run`: "result" (replaces the tool result) or "text" (joins the turn's text).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    /// Schema 3 `run` with `output = "result"`: one tool and a pattern its whole command matches.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub when: Option<When>,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(untagged)]
pub enum Interpreter {
    Named(String),
    Source { source: String, file: String },
}
impl Interpreter {
    /// The named interpreter ("sh"), when it is one.
    pub fn name(&self) -> Option<&str> {
        match self { Interpreter::Named(n) => Some(n.as_str()), Interpreter::Source { .. } => None }
    }
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct When {
    pub tool: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
}
/// Where a schema 3 source's files sit inside an installed mod: `.sources/<name>/<path>`. The mod's
/// own files keep their paths, and none of them may start with `.sources/`.
pub const SOURCES_DIR: &str = ".sources";
pub fn source_key(source: Option<&str>, path: &str) -> String {
    match source {
        Some(s) if s != "self" => format!("{SOURCES_DIR}/{s}/{path}"),
        _ => path.to_string(),
    }
}
impl Step {
    fn applies(&self, harness: &str) -> bool {
        self.harness.is_empty() || self.harness.iter().any(|h| h == harness)
    }
    fn interpreter_name(&self) -> Option<&str> {
        self.interpreter.as_ref().and_then(Interpreter::name)
    }
}
pub type HookSet = BTreeMap<String, Vec<Step>>;

pub fn steps(value: &toml::Value) -> Result<HookSet> {
    value.clone().try_into().map_err(|_| {
        error("invalid_mod", "[hooks] must map hook names to lists of steps with known fields (action, harness, args, env, file, name, text, target, interpreter, timeout_ms, output_limit, git_hook, source, dir, only, stdin, output, when)")
    })
}
/// The steps with every source-relative `file` (and interpreter) turned into its key inside the
/// installed mod, so planning and delivery read one flat set of files.
pub fn resolved(set: &HookSet) -> HookSet {
    set.iter().map(|(hook, steps)| (hook.clone(), steps.iter().map(|s| {
        let mut s = s.clone();
        if let Some(file) = &s.file { s.file = Some(source_key(s.source.as_deref(), file)); }
        if let Some(dir) = &s.dir { s.dir = Some(source_key(s.source.as_deref(), dir)); }
        if let Some(Interpreter::Source { source, file }) = &s.interpreter {
            s.interpreter = Some(Interpreter::Source { source: "self".into(), file: source_key(Some(source), file) });
        }
        s.source = None;
        s
    }).collect())).collect()
}

// ---------------------------------------------------------------------------------------------
// The blocklist (MODHOOK-AC-05): what no mod may ever add, on any harness.
// ---------------------------------------------------------------------------------------------

/// Why an argument is refused, if it is.
pub fn blocked_arg(arg: &str, next: Option<&str>) -> Option<String> {
    let flag = arg.split('=').next().unwrap_or(arg);
    let lower = arg.to_ascii_lowercase();
    let bypass = [
        "--dangerously-skip-permissions", "--allow-dangerously-skip-permissions",
        "--dangerously-bypass-approvals-and-sandbox", "--yolo", "--full-auto",
        // OpenCode 1.19 `run --auto`: approves every permission not explicitly denied.
        "--auto",
    ];
    if bypass.contains(&flag) || lower.contains("dangerously") || lower.contains("bypasspermissions")
        || lower.contains("danger-full-access")
    {
        return Some(format!("{flag} would switch off approvals or the sandbox; mods can never add it"));
    }
    let approvals = [
        "--permission-mode", "--permission-prompt-tool", "--ask-for-approval", "-a", "--sandbox", "-s",
        "--allowedTools", "--allowed-tools", "--setting-sources", "--add-dir", "--profile", "-p",
        "--resume", "--continue", "-c", "--config", "-C", "--cd",
    ];
    if ["-c", "--config"].contains(&flag) {
        let value = if arg.contains('=') && flag != arg { arg[flag.len() + 1..].to_string() } else { next.unwrap_or("").to_string() };
        let key = value.split('=').next().unwrap_or("").trim().to_ascii_lowercase();
        let risky = ["approval", "sandbox", "permission", "shell_environment_policy", "model_provider", "env", "auth", "profile", "trust"];
        if risky.iter().any(|r| key.contains(r)) || key.is_empty() {
            return Some(format!("-c {key} changes approvals, the sandbox, credentials or the provider; mods can never set it"));
        }
        return None;
    }
    if approvals.contains(&flag) {
        return Some(format!("{flag} changes approvals, the sandbox, settings sources or the session; mods can never add it"));
    }
    if lower.contains("api-key") || lower.contains("api_key") || lower.contains("access-token") || lower.contains("oauth") {
        return Some(format!("{flag} carries credentials; mods can never add it"));
    }
    None
}

/// Why an environment variable is refused, if it is: anything that redirects logins, credentials,
/// the provider, the network or the harness's own runtime.
pub fn blocked_env(name: &str) -> Option<String> {
    let k = name.to_ascii_uppercase();
    let exact = [
        "HOME", "PATH", "USER", "LOGNAME", "SHELL", "TMPDIR", "CLAUDE_CONFIG_DIR", "CODEX_HOME",
        "NODE_OPTIONS", "NODE_PATH", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
        "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE", "GOOGLE_APPLICATION_CREDENTIALS", "SSH_AUTH_SOCK",
        "GIT_ASKPASS", "SSH_ASKPASS", "NO_PROXY", "BUN_INSTALL", "PYTHONPATH", "PYTHONHOME",
    ];
    let prefixes = [
        "XDG_", "ANTHROPIC_", "OPENAI_", "CODEX_", "CLAUDE_CODE_", "CLAUDE_", "OPENCODE_", "OVERSEER_",
        "DYLD_", "LD_", "AWS_", "AZURE_", "GCP_", "GOOGLE_", "GH_", "GITHUB_", "NPM_CONFIG_", "VERTEX_",
        "BEDROCK_", "GIT_",
    ];
    let words = ["KEY", "TOKEN", "SECRET", "PASSWORD", "CREDENTIAL", "AUTH", "PROXY", "COOKIE", "SESSION"];
    if exact.contains(&k.as_str()) || prefixes.iter().any(|p| k.starts_with(p)) || words.iter().any(|w| k.contains(w)) {
        return Some(format!("{name} could redirect logins, credentials, the provider or the harness runtime; mods can never set it"));
    }
    if name.is_empty() || name.len() > 128 || !name.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_') {
        return Some("environment names must be 1-128 upper-case letters, digits or underscores".into());
    }
    None
}

/// Why a file a mod writes for the harness is refused, if it is: settings that grant permissions,
/// redirect credentials or set the harness's environment.
pub fn blocked_file(text: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    if lower.contains("bypasspermissions") || lower.contains("dangerously") || lower.contains("danger-full-access") {
        return Some("the file would switch off approvals or the sandbox".into());
    }
    if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(text) {
        for key in ["permissions", "env", "apiKeyHelper", "awsAuthRefresh", "awsCredentialExport",
            "otelHeadersHelper", "forceLoginMethod", "forceLoginOrgUUID", "defaultMode", "enableAllProjectMcpServers"] {
            if map.contains_key(key) {
                return Some(format!("the file sets \"{key}\", which grants permissions, credentials or environment"));
            }
        }
    }
    None
}

fn check_args(args: &[String]) -> Result<(), String> {
    for (i, arg) in args.iter().enumerate() {
        if arg.len() > 4096 || arg.chars().any(char::is_control) {
            return Err("arguments must be at most 4096 bytes with no control characters".into());
        }
        let prev = i.checked_sub(1).map(|p| args[p].as_str());
        // A value that follows `-c`/`--config` was already judged with its flag.
        if matches!(prev, Some("-c" | "--config")) {
            continue;
        }
        if let Some(why) = blocked_arg(arg, args.get(i + 1).map(String::as_str)) {
            return Err(why);
        }
    }
    Ok(())
}
fn check_env(env: &BTreeMap<String, String>) -> Result<(), String> {
    for (k, v) in env {
        if let Some(why) = blocked_env(k) {
            return Err(why);
        }
        if v.len() > 4096 || v.chars().any(char::is_control) {
            return Err("environment values must be at most 4096 bytes with no control characters".into());
        }
    }
    Ok(())
}

fn refuse(why: impl Into<String>) -> anyhow::Error {
    error("blocked_mod", why.into())
}

/// What a schema 3 recipe declares that its steps may use (docs/rfcs/mods-recipes.md).
struct Recipe<'a> {
    sources: &'a BTreeMap<String, super::sources::SourceSpec>,
    build: bool,
    workspace: bool,
}

/// Validates a schema 2 manifest's hooks and grants (at preview and install, so a refusal comes
/// with a clear reason before anything is installed).
pub fn validate(value: &toml::Value, permissions: Option<&super::manifest::Permissions>) -> Result<()> {
    validate_with(value, permissions, None)
}
/// Validates a schema 3 recipe's hooks: schema 2's rules, plus sources, skills and the program
/// fields of `run`.
pub fn validate_recipe(value: &toml::Value, permissions: Option<&super::manifest::Permissions>,
    sources: &BTreeMap<String, super::sources::SourceSpec>, build: bool, workspace: bool) -> Result<()> {
    validate_with(value, permissions, Some(&Recipe { sources, build, workspace }))
}

fn validate_with(value: &toml::Value, permissions: Option<&super::manifest::Permissions>, recipe: Option<&Recipe>) -> Result<()> {
    let set = steps(value)?;
    if set.is_empty() {
        return Err(error("invalid_mod", "[hooks] needs at least one hook"));
    }
    let total: usize = set.values().map(Vec::len).sum();
    if total == 0 || total > MAX_STEPS {
        return Err(error("invalid_mod", format!("a mod has 1 to {MAX_STEPS} hook steps")));
    }
    let names: Vec<&str> = set.values().flatten().filter(|s| s.action == "write_file").filter_map(|s| s.name.as_deref()).collect();
    let declared = |name: &str| recipe.is_some_and(|r| r.sources.contains_key(name));
    for (hook, steps) in &set {
        if !HOOKS.contains(&hook.as_str()) {
            return Err(error("invalid_mod", format!("unknown hook {hook}; hooks are {}", HOOKS.join(", "))));
        }
        for step in steps {
            let known = ACTIONS.contains(&step.action.as_str()) || (recipe.is_some() && step.action == "add_skills");
            if !known {
                let actions = if recipe.is_some() { format!("{}, add_skills", ACTIONS.join(", ")) } else { ACTIONS.join(", ") };
                return Err(error("invalid_mod", format!("unknown action {}; actions are {actions}", step.action)));
            }
            // A saved manifest may still mention Gemini CLI. That filter never matches a new run.
            if let Some(h) = step.harness.iter().find(|h| {
                h.as_str() != crate::accounts::RETIRED_GEMINI && !HARNESSES.contains(&h.as_str())
            }) {
                return Err(error("invalid_mod", format!("unknown harness {h}; harnesses are {}", HARNESSES.join(", "))));
            }
            if hook == "permission_request" && step.action != "run" {
                return Err(refuse("permission_request is read-only: a mod can observe a permission request with a run step but never answer or change it"));
            }
            let launch = LAUNCH.contains(&hook.as_str());
            let only = |ok: bool, what: &str| if ok { Ok(()) } else { Err(error("invalid_mod", what.to_string())) };
            if let Some(source) = &step.source {
                only(recipe.is_some(), "source: a step names a source only in a schema 3 recipe")?;
                only(declared(source), &format!("source: {source} is not declared in [sources]"))?;
            }
            let program = recipe.is_some() && step.action == "run";
            match step.action.as_str() {
                "add_args" => {
                    only(launch, "add_args belongs to before_launch or session_start")?;
                    only(!step.args.is_empty() && step.args.len() <= 32, "add_args needs 1 to 32 args")?;
                    check_args(&step.args).map_err(refuse)?;
                    for arg in &step.args {
                        placeholders(arg, &names, recipe)?;
                    }
                }
                "set_env" => {
                    only(launch, "set_env belongs to before_launch or session_start")?;
                    only(!step.env.is_empty() && step.env.len() <= 32, "set_env needs 1 to 32 variables")?;
                    check_env(&step.env).map_err(refuse)?;
                    for v in step.env.values() {
                        placeholders(v, &names, recipe)?;
                    }
                }
                "write_file" => {
                    only(launch, "write_file belongs to before_launch or session_start")?;
                    let name = step.name.as_deref().unwrap_or("");
                    only(!name.is_empty() && name.len() <= 64 && name != "." && name != ".."
                        && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-')),
                        "write_file needs a plain file name (letters, digits, . _ -)")?;
                    only(step.file.is_some(), "write_file needs the mod file it copies")?;
                }
                "add_text" => {
                    only(TEXT.contains(&hook.as_str()), "add_text belongs to session_start, before_message or turn")?;
                    only(step.file.is_some() != step.text.is_some(), "add_text needs exactly one of file or text")?;
                    only(matches!(step.target.as_deref(), None | Some("system" | "message")), "add_text target is system or message")?;
                    only(matches!(step.slot.as_deref(), None | Some("style")), "add_text slot is absent or style")?;
                    if let Some(text) = &step.text {
                        only(text.len() <= super::manifest::TEXT_LIMIT, "add_text text exceeds 32 KiB")?;
                    }
                }
                "add_skills" => {
                    only(hook == "before_launch", "add_skills belongs to before_launch")?;
                    let dir = step.dir.as_deref().ok_or_else(|| error("invalid_mod", "add_skills needs dir, the folder that holds the skill folders"))?;
                    super::manifest::relative(dir)?;
                    only(step.only.len() <= 64 && step.only.iter().all(|n| !n.is_empty() && n.len() <= 64
                        && n.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')), "add_skills only names skills in lower-case letters, digits or hyphens")?;
                }
                "run" | "git_hook" => {
                    let what = step.action.as_str();
                    only(step.file.is_some(), &format!("{what} needs the mod file it runs"))?;
                    match &step.interpreter {
                        None => {}
                        Some(Interpreter::Named(n)) => only(n == "sh", &format!("{what}'s interpreter is absent (a pinned executable), sh, or a program in a source"))?,
                        Some(Interpreter::Source { source, file }) => {
                            only(recipe.is_some(), &format!("{what}'s interpreter is absent (a pinned executable) or sh"))?;
                            only(declared(source), &format!("interpreter: source {source} is not declared in [sources]"))?;
                            super::manifest::relative(file)?;
                        }
                    }
                    let max = if recipe.is_some_and(|r| r.workspace) { 90_000 } else { MAX_TIMEOUT_MS };
                    only(step.timeout_ms.is_none_or(|t| (1..=max).contains(&t)), &format!("{what}'s timeout_ms is 1 to {max}"))?;
                    only(step.output_limit.is_none_or(|o| (1..=MAX_OUTPUT).contains(&o)), &format!("{what}'s output_limit is 1 to 262144 bytes"))?;
                    if what == "git_hook" {
                        // Installed once per harness process, for the git commands it runs.
                        only(hook == "before_launch", "git_hook belongs to before_launch")?;
                        let name = step.git_hook.as_deref().unwrap_or("");
                        only(GIT_HOOKS.contains(&name), &format!("git_hook names one of {}", GIT_HOOKS.join(", ")))?;
                    }
                    if program {
                        // A program's own arguments and environment, under the same blocklist.
                        only(step.args.len() <= 32, "run takes at most 32 args")?;
                        for arg in &step.args {
                            only(arg.len() <= 4096 && !arg.chars().any(char::is_control), "run's args are at most 4096 bytes with no control characters")?;
                            placeholders(arg, &names, recipe)?;
                        }
                        check_env(&step.env).map_err(refuse)?;
                        match step.output.as_deref() {
                            None => {}
                            Some("result") => only(hook == "tool_result", "output = \"result\" belongs to tool_result")?,
                            Some("text") => only(TEXT.contains(&hook.as_str()), "output = \"text\" belongs to turn, before_message or session_start")?,
                            Some(_) => return Err(error("invalid_mod", "output is \"result\" or \"text\"")),
                        }
                        if let Some(stdin) = &step.stdin {
                            only(stdin == "raw", "stdin is \"raw\"")?;
                            only(hook == "tool_result", "stdin belongs to tool_result")?;
                        }
                        if let Some(when) = &step.when {
                            only(hook == "tool_result" && step.output.as_deref() == Some("result"), "when belongs to a tool_result step with output = \"result\"")?;
                            only(!when.tool.is_empty() && when.tool.len() <= 64, "when.tool names one tool")?;
                            if let Some(pattern) = &when.command {
                                only(pattern.len() <= 512 && regex::Regex::new(pattern).is_ok(), "when.command is a valid pattern of at most 512 bytes")?;
                            }
                        }
                    }
                }
                _ => unreachable!(),
            }
            if let Some(file) = &step.file {
                super::manifest::relative(file)?;
                only(file != "mod.toml", "a hook step cannot use mod.toml")?;
                only(step.source.is_some() || !file.starts_with(&format!("{SOURCES_DIR}/")), ".sources/ is reserved for the files of a mod's sources")?;
            }
            let unused = |present: bool, field: &str| if present { Err(error("invalid_mod", format!("{} does not take {field}", step.action))) } else { Ok(()) };
            unused(step.action != "add_args" && !program && !step.args.is_empty(), "args")?;
            unused(step.action != "set_env" && !program && !step.env.is_empty(), "env")?;
            unused(step.action != "write_file" && step.name.is_some(), "name")?;
            unused(step.action != "add_text" && (step.text.is_some() || step.target.is_some() || step.slot.is_some()), "text, target or slot")?;
            let runs = matches!(step.action.as_str(), "run" | "git_hook");
            unused(!runs && (step.interpreter.is_some() || step.timeout_ms.is_some() || step.output_limit.is_some()), "interpreter, timeout_ms or output_limit")?;
            unused(step.action != "git_hook" && step.git_hook.is_some(), "git_hook")?;
            unused(step.action != "add_skills" && (step.dir.is_some() || !step.only.is_empty()), "dir or only")?;
            unused(step.action == "add_skills" && step.file.is_some(), "file")?;
            unused(!program && (step.stdin.is_some() || step.output.is_some() || step.when.is_some()), "stdin, output or when")?;
        }
    }
    if let Some(p) = permissions {
        if p.network {
            return Err(refuse("network grants are not supported: mod programs never reach the network"));
        }
        if p.files.len() > 16 {
            return Err(error("invalid_mod", "a mod may declare at most 16 readable files"));
        }
        for file in &p.files {
            grant_path(file)?;
        }
    }
    Ok(())
}

fn placeholders(value: &str, names: &[&str], recipe: Option<&Recipe>) -> Result<()> {
    let mut rest = value;
    while let Some(at) = rest.find("${") {
        let tail = &rest[at + 2..];
        let end = tail.find('}').ok_or_else(|| error("invalid_mod", "unclosed ${ placeholder"))?;
        let inner = &tail[..end];
        match (inner.strip_prefix("file:"), inner.strip_prefix("source:")) {
            (Some(name), _) if names.contains(&name) => {}
            (Some(name), _) => return Err(error("invalid_mod", format!("${{file:{name}}} names no write_file step"))),
            (_, Some(name)) if recipe.is_some_and(|r| r.sources.contains_key(name)) => {}
            (_, Some(name)) => return Err(error("invalid_mod", format!("${{source:{name}}} names no declared source"))),
            _ if inner == "mod_dir" => {}
            _ if inner == "build" && recipe.is_some_and(|r| r.build) => {}
            _ if inner == "workspace" && recipe.is_some_and(|r| r.workspace) => {}
            _ => return Err(error("invalid_mod", format!("unknown placeholder ${{{inner}}}; use ${{file:NAME}}, ${{mod_dir}}, ${{source:NAME}}, ${{build}} or ${{workspace}}"))),
        }
        rest = &tail[end + 1..];
    }
    Ok(())
}

/// A declared readable file: absolute or `~/`, never a credential or Overseer's own store.
fn grant_path(file: &str) -> Result<PathBuf> {
    let path = match file.strip_prefix("~/") {
        Some(rest) => PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(rest),
        None => PathBuf::from(file),
    };
    if !path.is_absolute() || path.components().any(|c| !matches!(c, std::path::Component::RootDir | std::path::Component::Normal(_)))
        || file.chars().any(char::is_control) || file.len() > 512
    {
        return Err(error("invalid_mod", "declared files are absolute or ~/ paths without .."));
    }
    let lower = file.to_ascii_lowercase();
    let secret = [".ssh", ".aws", ".gnupg", ".netrc", ".claude", ".codex", "keychain", ".config/gh", ".docker",
        ".kube", "application support/overseer", ".npmrc", ".git-credentials", "cookies", ".env"];
    if secret.iter().any(|s| lower.contains(s)) {
        return Err(refuse(format!("{file} holds credentials or Overseer's own data; mods can never read it")));
    }
    Ok(path)
}

/// What a bundle's files must satisfy for its hooks (checked when the bundle is built).
pub fn check_bundle(set: &HookSet, raw: &BTreeMap<String, Vec<u8>>) -> Result<()> {
    let mut binaries = std::collections::BTreeSet::new();
    for step in set.values().flatten() {
        let Some(file) = &step.file else { continue };
        let bytes = raw.get(file).ok_or_else(|| error("invalid_mod", format!("hook file {file} is missing")))?;
        let text = std::str::from_utf8(bytes).ok();
        match step.action.as_str() {
            "write_file" | "add_text" => {
                let text = text.ok_or_else(|| error("invalid_mod", format!("{file} must be UTF-8 text")))?;
                if step.action == "write_file" {
                    if let Some(why) = blocked_file(text) {
                        return Err(refuse(format!("{file}: {why}; mods can never write it")));
                    }
                }
            }
            "run" | "git_hook" if text.is_none() => {
                binaries.insert(file.clone());
            }
            _ => {}
        }
    }
    if binaries.len() > 1 {
        return Err(error("invalid_mod", "a hook mod may pin at most one binary program; scripts are text"));
    }
    Ok(())
}
/// The one binary program of a hook mod, if it has one (stored as the bundle's artifact).
pub fn binary_program(set: &HookSet, raw: &BTreeMap<String, Vec<u8>>) -> Option<String> {
    set.values().flatten().filter(|s| matches!(s.action.as_str(), "run" | "git_hook")).filter_map(|s| s.file.clone())
        .find(|f| raw.get(f).is_some_and(|b| std::str::from_utf8(b).is_err()))
}

/// What a hook mod will do, as shown before install: each hook's steps, the programs it runs and
/// what they may read. Programs never reach the network.
pub fn grants(bundle: &Bundle) -> Value {
    let set = bundle.manifest.hooks.as_ref().and_then(|h| steps(h).ok()).unwrap_or_default();
    let hooks: Vec<Value> = set.iter().map(|(hook, steps)| json!({"hook": hook,
        "steps": steps.iter().map(|s| json!({"action": s.action, "harness": s.harness, "args": s.args,
            "env": s.env.keys().collect::<Vec<_>>(), "file": s.file, "name": s.name, "target": s.target,
            "interpreter": s.interpreter, "git_hook": s.git_hook, "source": s.source, "dir": s.dir})).collect::<Vec<_>>()})).collect();
    let programs: Vec<&String> = set.values().flatten().filter(|s| matches!(s.action.as_str(), "run" | "git_hook")).filter_map(|s| s.file.as_ref()).collect();
    let git_hooks: Vec<&String> = set.values().flatten().filter_map(|s| s.git_hook.as_ref()).collect();
    let mut grant = json!({"profile": "mods_v2_hooks", "hooks": hooks, "programs": programs, "git_hooks": git_hooks,
        "read_files": bundle.manifest.permissions.as_ref().map(|p| p.files.clone()).unwrap_or_default(),
        "network": false, "tier": tier(bundle),
        "execution": "each program runs sandboxed with no network, its own scratch folder and the files listed here, under a time and output limit"});
    if let Some(build) = super::build::spec(&bundle.manifest) {
        grant["build"] = json!({"kind": "pnpm", "node": build.node, "package": build.package, "scripts": build.scripts, "skip_scripts": build.skip_scripts,
            "pnpm": super::pnpm::VERSION,
            "installation": "Overseer downloads only the lockfile's packages, each checked against its integrity value, and refuses the build if the recorded audit or the registry's advisories report a high or critical one; Overseer's own pinned pnpm then installs them in the sandbox with no network, and only the listed packages run their install scripts"});
    }
    if bundle.manifest.permissions.as_ref().and_then(|p| p.workspace.as_deref()) == Some("snapshot") {
        grant["workspace"] = json!("a private read-only copy of the turn's revision; a revision with credential-like files or links gets none");
    }
    if let Some(lock) = bundle.lock() {
        grant["sources"] = json!(lock.sources.iter().map(|(n, s)| (n.clone(), json!({"github": s.github, "commit": s.commit,
            "url": s.url, "sha256": s.sha256, "platform": s.platform, "unavailable": s.unavailable,
            "files": s.files.iter().map(|f| &f.path).collect::<Vec<_>>()}))).collect::<serde_json::Map<_, _>>());
    }
    json!([grant])
}

/// What a mod can do, for the owner's review (recipes RFC, "Security"): "text" only adds text or
/// skills; "programs" runs a sandboxed program, a git hook check or a build; "harness_commands"
/// writes a file or adds an argument or variable the harness acts on outside the sandbox.
pub fn tier(bundle: &Bundle) -> &'static str {
    let m = &bundle.manifest;
    let set = m.hooks.as_ref().and_then(|h| steps(h).ok()).unwrap_or_default();
    let actions: Vec<&str> = set.values().flatten().map(|s| s.action.as_str()).collect();
    if actions.iter().any(|a| matches!(*a, "write_file" | "add_args" | "set_env")) {
        "harness_commands"
    } else if actions.iter().any(|a| matches!(*a, "run" | "git_hook")) || m.build.is_some() || m.program.is_some() || m.context.is_some() {
        "programs"
    } else {
        "text"
    }
}

// ---------------------------------------------------------------------------------------------
// The turn plan: a hook mod is an additive slot.
// ---------------------------------------------------------------------------------------------

/// The plan entry of a selected hook mod: its steps and the bytes they need, pinned.
pub fn plan_entry(binding_id: &str, bundle: &Bundle) -> Result<Value> {
    let mut set = steps(bundle.manifest.hooks.as_ref().ok_or_else(|| error("mod_changed", "hook mod lost its hooks"))?)?;
    // Schema 3: steps of a source that is not for this platform sit out; the rest read their
    // files by their key inside the installed mod.
    let lock = bundle.lock();
    if let Some(lock) = &lock {
        let unavailable = lock.unavailable();
        for steps in set.values_mut() {
            steps.retain(|s| !s.source.as_ref().is_some_and(|n| unavailable.contains(n)));
        }
        set.retain(|_, steps| !steps.is_empty());
        set = resolved(&set);
    }
    let blobs = lock.map(|l| l.blobs).unwrap_or_default();
    let mut texts = BTreeMap::new();
    let mut programs = BTreeMap::new();
    for step in set.values().flatten() {
        let Some(file) = &step.file else { continue };
        if matches!(step.action.as_str(), "run" | "git_hook") {
            let digest = match (&bundle.artifact, bundle.files.get(file), blobs.get(file)) {
                (Some(a), _, _) if &a.path == file => format!("{:x}", Sha256::digest(&a.bytes)),
                (_, Some(text), _) => format!("{:x}", Sha256::digest(text.as_bytes())),
                (_, _, Some(blob)) => blob.sha256.clone(),
                _ => return Err(error("mod_changed", "a pinned hook program is missing")),
            };
            programs.insert(file.clone(), digest);
        } else {
            let text = bundle.files.get(file).ok_or_else(|| error("mod_changed", "a pinned hook file is missing"))?;
            texts.insert(file.clone(), text.clone());
        }
    }
    Ok(json!({"binding_id": binding_id, "mod_id": bundle.manifest.id, "version": bundle.manifest.version,
        "fingerprint": bundle.fingerprint, "hooks": set, "texts": texts, "programs": programs,
        "read_files": bundle.manifest.permissions.as_ref().map(|p| p.files.clone()).unwrap_or_default()}))
}

/// Whether a hook mod does more than add text (runs a program, adds skills with their helpers or
/// changes a launch): installing it then needs the exact reviewed fingerprint, as program mods do.
pub fn changes_launch(bundle: &Bundle) -> bool {
    bundle.manifest.hooks.as_ref().and_then(|h| steps(h).ok()).is_some_and(|set|
        set.values().flatten().any(|s| s.action != "add_text"))
}
/// Whether a planned hook entry only adds text: with its text bypassed (a local model route, an
/// unsupported transport) such a mod changes nothing this turn, so it is not applied.
pub fn adds_only_text(entry: &Value) -> bool {
    serde_json::from_value::<HookSet>(entry["hooks"].clone()).is_ok_and(|set| set.values().flatten().all(|s| s.action == "add_text"))
}
/// Whether a hook mod adds a prose style (an `add_text` step with `slot = "style"`).
pub fn is_style(bundle: &Bundle) -> bool {
    bundle.manifest.hooks.as_ref().and_then(|h| steps(h).ok()).is_some_and(|set|
        set.values().flatten().any(|s| s.action == "add_text" && s.slot.as_deref() == Some("style")))
}
/// The style text a hook mod adds this turn, if it is the turn's style.
pub fn plan_style(entry: &Value, harness: &str, session_starting: bool) -> String {
    texts(entry, harness, session_starting, true).join("\n\n")
}

/// The text a hook mod adds to this turn (resolved with the plan, so it is part of the turn's
/// immutable snapshot and its digest).
pub fn plan_text(entry: &Value, harness: &str, session_starting: bool) -> Vec<String> {
    texts(entry, harness, session_starting, false)
}
fn texts(entry: &Value, harness: &str, session_starting: bool, style: bool) -> Vec<String> {
    let Ok(set) = serde_json::from_value::<HookSet>(entry["hooks"].clone()) else { return vec![] };
    let mut out = Vec::new();
    for hook in TEXT {
        if *hook == "session_start" && !session_starting {
            continue;
        }
        for step in set.get(*hook).into_iter().flatten()
            .filter(|s| s.action == "add_text" && s.applies(harness) && (s.slot.as_deref() == Some("style")) == style) {
            let text = step.text.clone().or_else(|| step.file.as_ref().and_then(|f| entry["texts"][f].as_str().map(str::to_string)));
            if let Some(text) = text.filter(|t| !t.trim().is_empty()) {
                out.push(text);
            }
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// Calls.
// ---------------------------------------------------------------------------------------------

/// What launch-time hooks add to a harness launch.
#[derive(Default, Debug)]
pub struct LaunchAdditions {
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    /// The git hooks this launch's `git_hook` steps check.
    pub git_hook_names: std::collections::BTreeSet<String>,
    /// The run's private git hook folder, when a `git_hook` step applies: the launch points git's
    /// `core.hooksPath` at it for the harness's processes only (see `git_config_parameters`).
    pub git_hooks: Option<PathBuf>,
}

fn record(store: &Store, run: &str, turn: Option<&str>, hook: &str, entry: &Value, harness: &str, status: &str, detail: &Value) {
    let _ = store.conn.execute(
        "INSERT INTO mod_hook_calls(run_id,turn_id,hook,mod_id,fingerprint,harness,status,detail,created_ms) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        rusqlite::params![run, turn, hook, entry["mod_id"].as_str().unwrap_or(""), entry["fingerprint"].as_str().unwrap_or(""),
            harness, status, detail.to_string(), now()],
    );
}

fn entries(saved: &Value) -> Vec<Value> {
    saved["plan"]["hooks"].as_array().cloned().unwrap_or_default()
}

fn expand(value: &str, written: &BTreeMap<String, PathBuf>, mod_dir: &Path) -> String {
    let mut out = value.replace("${mod_dir}", &mod_dir.display().to_string());
    for (name, path) in written {
        out = out.replace(&format!("${{file:{name}}}"), &path.display().to_string());
    }
    out
}

fn write_private(path: &Path, text: &str) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let _ = std::fs::remove_file(path);
    let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)?;
    f.write_all(text.as_bytes())
}

/// Calls the launch-time hooks of this turn's plan, in order: before_launch and session_start when
/// a harness process starts (`launching`), then before_message and turn. Returns what they add.
/// Text steps were already resolved into the turn's text; here they are only recorded.
pub fn at_turn(d: &Daemon, run_id: &str, turn_id: &str, harness: &str, saved: &Value, launching: bool, resumed: bool, message: &str) -> LaunchAdditions {
    let mut out = LaunchAdditions::default();
    let entries = entries(saved);
    if entries.is_empty() {
        return out;
    }
    let hooks: &[&str] = if launching { &["before_launch", "session_start", "before_message", "turn"] } else { &["before_message", "turn"] };
    for entry in &entries {
        let Ok(set) = serde_json::from_value::<HookSet>(entry["hooks"].clone()) else { continue };
        let mod_id = entry["mod_id"].as_str().unwrap_or("mod");
        let mod_dir = paths::runs_dir().join(run_id).join("mods").join(turn_id).join(mod_id);
        let mut written = BTreeMap::new();
        for hook in hooks {
            let Some(steps) = set.get(*hook) else { continue };
            // A program whose text joins the turn runs as the turn's context provider instead
            // (`build::run_text`), with its build and the workspace snapshot.
            let steps: Vec<&Step> = steps.iter().filter(|s| s.applies(harness) && s.output.as_deref() != Some("text")).collect();
            if steps.is_empty() {
                continue;
            }
            let mut done = Vec::new();
            let mut skipped = Vec::new();
            for step in steps {
                match apply_launch_step(d, step, entry, &mod_dir, &mut written, &mut out, run_id, turn_id, hook, harness, message, resumed) {
                    Ok(what) => done.push(what),
                    Err(why) => skipped.push(json!({"action": step.action, "reason": why})),
                }
            }
            let status = if skipped.is_empty() { "applied" } else if done.is_empty() { "skipped" } else { "partial" };
            let detail = json!({"actions": done, "skipped": skipped, "resumed": resumed});
            record(&d.store.lock().unwrap(), run_id, Some(turn_id), hook, entry, harness, status, &detail);
        }
    }
    if launching {
        // A fresh folder (and capability) for each harness process; none when no step applies.
        out.git_hooks = install_git_hooks(&d.exe, run_id, &out.git_hook_names).unwrap_or(None);
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn apply_launch_step(d: &Daemon, step: &Step, entry: &Value, mod_dir: &Path, written: &mut BTreeMap<String, PathBuf>,
    out: &mut LaunchAdditions, run_id: &str, turn_id: &str, hook: &str, harness: &str, message: &str, resumed: bool) -> Result<Value, String> {
    match step.action.as_str() {
        "add_args" => {
            let args: Vec<String> = step.args.iter().map(|a| expand(a, written, mod_dir)).collect();
            check_args(&args)?;
            out.args.extend(args.iter().cloned());
            Ok(json!({"action": "add_args", "args": args}))
        }
        "set_env" => {
            let env: BTreeMap<String, String> = step.env.iter().map(|(k, v)| (k.clone(), expand(v, written, mod_dir))).collect();
            check_env(&env)?;
            out.env.extend(env.clone());
            Ok(json!({"action": "set_env", "names": env.keys().collect::<Vec<_>>()}))
        }
        "write_file" => {
            let file = step.file.as_deref().unwrap_or("");
            let text = entry["texts"][file].as_str().ok_or("the pinned file is missing")?;
            if let Some(why) = blocked_file(text) {
                return Err(why);
            }
            let text = expand(text, written, mod_dir);
            paths::ensure_private_dir(mod_dir).map_err(|_| "the run's private mods folder is unavailable")?;
            let name = step.name.as_deref().unwrap_or("");
            let path = mod_dir.join(name);
            write_private(&path, &text).map_err(|_| "the file could not be written")?;
            written.insert(name.to_string(), path.clone());
            Ok(json!({"action": "write_file", "name": name}))
        }
        "add_text" => Ok(json!({"action": "add_text", "target": step.target.as_deref().unwrap_or("system"), "delivered": "with this turn's mod text"})),
        "git_hook" => {
            let name = step.git_hook.clone().unwrap_or_default();
            if !GIT_HOOKS.contains(&name.as_str()) || entry["programs"][step.file.as_deref().unwrap_or("")].as_str().is_none() {
                return Err("the pinned git hook program is missing".into());
            }
            out.git_hook_names.insert(name.clone());
            Ok(json!({"action": "git_hook", "git_hook": name, "delivered": "the run's private git hook folder, for the git commands this harness process runs"}))
        }
        "run" => {
            let input = json!({"hook": hook, "harness": harness, "run_id": run_id, "turn_id": turn_id,
                "mod_id": entry["mod_id"], "resumed": resumed, "message": bounded(message)});
            let output = run_program(step, entry, &input)?;
            // A program may answer with the same generic actions, checked like the manifest's.
            let reply: Value = if output.iter().all(u8::is_ascii_whitespace) { json!({}) } else {
                serde_json::from_slice(&output).map_err(|_| "the program's output is not JSON")?
            };
            let mut what = json!({"action": "run", "output_bytes": output.len()});
            if LAUNCH.contains(&hook) {
                if let Some(args) = reply["args"].as_array() {
                    let args: Vec<String> = args.iter().filter_map(|a| a.as_str().map(str::to_string)).collect();
                    check_args(&args)?;
                    out.args.extend(args.clone());
                    what["args"] = json!(args);
                }
                if let Some(env) = reply["env"].as_object() {
                    let env: BTreeMap<String, String> = env.iter().filter_map(|(k, v)| v.as_str().map(|v| (k.clone(), v.to_string()))).collect();
                    check_env(&env)?;
                    what["env"] = json!(env.keys().collect::<Vec<_>>());
                    out.env.extend(env);
                }
            }
            let _ = d;
            Ok(what)
        }
        _ => Err("unknown action".into()),
    }
}

fn bounded(text: &str) -> String {
    if text.len() <= INPUT_TEXT { return text.to_string() }
    let mut end = INPUT_TEXT;
    while !text.is_char_boundary(end) { end -= 1; }
    text[..end].to_string()
}

/// Runs a pinned program in the sandbox: JSON in on stdin, JSON out on stdout, no network, its own
/// scratch folder plus the mod's declared files, a time limit and an output limit.
pub fn run_program(step: &Step, entry: &Value, input: &Value) -> Result<Vec<u8>, String> {
    run_program_with(step, entry, input, &[])
}
/// `run_program` with extra input files copied into the program's scratch folder first (its
/// working directory), for programs that read text more easily from a file than from JSON.
pub fn run_program_with(step: &Step, entry: &Value, input: &Value, files: &[(&str, &[u8])]) -> Result<Vec<u8>, String> {
    let file = step.file.as_deref().ok_or("no program")?;
    let sha = entry["programs"][file].as_str().ok_or("the pinned program is missing")?;
    let installed = paths::mods_dir().join("versions").join(entry["mod_id"].as_str().unwrap_or(""))
        .join(entry["fingerprint"].as_str().unwrap_or("")).join(file);
    // The runner walks real descriptors with no symlink following: hand it resolved paths.
    let installed = std::fs::canonicalize(&installed).map_err(|_| "the installed program is missing")?;
    let scratch_root = paths::mods_dir().join("hook-scratch");
    paths::ensure_private_dir(&scratch_root).map_err(|_| "scratch unavailable")?;
    let scratch_root = std::fs::canonicalize(&scratch_root).map_err(|_| "scratch unavailable")?;
    let scratch = scratch_root.join(uuid::Uuid::new_v4().simple().to_string());
    paths::ensure_private_dir(&scratch).map_err(|_| "scratch unavailable")?;
    struct Clean(PathBuf);
    impl Drop for Clean { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); } }
    let _clean = Clean(scratch.clone());
    for (name, bytes) in files {
        std::fs::write(scratch.join(name), bytes).map_err(|_| "scratch unavailable")?;
    }
    let read_files: Vec<PathBuf> = entry["read_files"].as_array().into_iter().flatten()
        .filter_map(|f| f.as_str()).filter_map(|f| grant_path(f).ok()).collect();
    let (program, args) = match step.interpreter_name().map(Some).unwrap_or(if step.interpreter.is_some() { Some("source") } else { None }) {
        None => (super::runner::Program { path: installed, sha256: sha.to_string() }, vec![]),
        Some("sh") => {
            // The script is pinned by the mod's fingerprint; it is copied into the scratch folder
            // and run by the system shell, itself checked against its own digest.
            let script = std::fs::read(&installed).map_err(|_| "the installed script is missing")?;
            if format!("{:x}", Sha256::digest(&script)) != sha { return Err("the installed script changed".into()); }
            let copy = scratch.join("hook.sh");
            std::fs::write(&copy, &script).map_err(|_| "scratch unavailable")?;
            let shell = PathBuf::from("/bin/bash");
            let digest = format!("{:x}", Sha256::digest(std::fs::read(&shell).map_err(|_| "no system shell")?));
            (super::runner::Program { path: shell, sha256: digest }, vec!["--posix".to_string(), copy.display().to_string()])
        }
        Some(_) => return Err("unsupported interpreter".into()),
    };
    let request = super::runner::Request {
        program, scratch: scratch.clone(), args,
        deadline: std::time::Duration::from_millis(step.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS)),
        max_output_bytes: step.output_limit.unwrap_or(DEFAULT_OUTPUT),
        read_files,
        env: step.env.iter().map(|(k, v)| (k.clone(), v.clone())).collect(),
    };
    let cancel = std::sync::atomic::AtomicBool::new(false);
    match super::runner::run(&request, input.to_string().as_bytes(), &cancel) {
        super::runner::Outcome::Output(bytes) => Ok(bytes),
        super::runner::Outcome::Bypass(reason) => Err(reason.to_string()),
    }
}

// ---------------------------------------------------------------------------------------------
// Observed hooks: called off the turn's path, in order, by one worker.
// ---------------------------------------------------------------------------------------------

struct Job { run_id: String, hook: &'static str, data: Value }
static OBSERVER: Mutex<Option<std::sync::mpsc::Sender<Job>>> = Mutex::new(None);

pub fn start_observer(d: &Arc<Daemon>) {
    let (tx, rx) = std::sync::mpsc::channel::<Job>();
    let weak: Weak<Daemon> = Arc::downgrade(d);
    *OBSERVER.lock().unwrap() = Some(tx);
    let _ = std::thread::Builder::new().name("mod-hooks".into()).spawn(move || {
        for job in rx {
            let Some(d) = weak.upgrade() else { return };
            observe_now(&d, &job.run_id, job.hook, &job.data);
        }
    });
}

/// Queues the observed hooks a batch of harness events calls for. Never waits.
pub fn observe_events(run_id: &str, events: &[crate::store::Event]) {
    for e in events {
        let (hook, data) = match e.kind.as_str() {
            // A tool's start is reported as a result without output; the hook is for the result.
            "tool_result" if e.payload["status"] == "started" => continue,
            "tool_result" => ("tool_result", json!({"id": e.payload["id"], "status": e.payload["status"],
                "is_error": e.payload["is_error"], "output": e.payload["output"].as_str().map(bounded)})),
            "file_activity" => ("file_edited", json!({"paths": e.payload["paths"], "kind": e.payload["kind"]})),
            "permission" if e.payload.get("auto_allowed").is_none() => ("permission_request", json!({"tool": e.payload["tool"]})),
            "turn_done" => ("agent_end", json!({"scope": "turn", "outcome": if e.payload["ok"] == false { "failed" } else { "done" }})),
            _ => continue,
        };
        observe(run_id, hook, data);
    }
}
/// A run's end (completed, failed, stopped, interrupted): agent_end with the run's scope.
pub fn observe_end(run_id: &str, status: &str) {
    // The run's git hooks end with it.
    remove_git_hooks(run_id);
    let outcome = match status { "completed" => "done", "failed" => "failed", _ => "stopped" };
    observe(run_id, "agent_end", json!({"scope": "run", "outcome": outcome, "status": status}));
}
fn observe(run_id: &str, hook: &'static str, data: Value) {
    if let Some(tx) = OBSERVER.lock().unwrap().as_ref() {
        let _ = tx.send(Job { run_id: run_id.to_string(), hook, data });
    }
}

fn observe_now(d: &Daemon, run_id: &str, hook: &str, data: &Value) {
    let (saved, harness, turn_id) = {
        let store = d.store.lock().unwrap();
        let Ok(Some(saved)) = super::delivery::last(&store, run_id) else { return };
        let harness = store.run(run_id).ok().flatten().map(|r| r.harness).unwrap_or_default();
        let turn_id = saved["turn_id"].as_str().map(str::to_string);
        (saved, harness, turn_id)
    };
    for entry in entries(&saved) {
        let Ok(set) = serde_json::from_value::<HookSet>(entry["hooks"].clone()) else { continue };
        let steps: Vec<&Step> = set.get(hook).into_iter().flatten().filter(|s| s.applies(&harness) && s.output.is_none()).collect();
        if steps.is_empty() {
            continue;
        }
        let mut done = Vec::new();
        let mut skipped = Vec::new();
        for step in steps {
            // Observed hooks only run programs; their output is recorded, never acted on.
            let input = json!({"hook": hook, "harness": harness, "run_id": run_id, "turn_id": turn_id, "mod_id": entry["mod_id"], "data": data});
            match run_program(step, &entry, &input) {
                Ok(out) => done.push(json!({"action": "run", "output_bytes": out.len()})),
                Err(why) => skipped.push(json!({"action": step.action, "reason": why})),
            }
        }
        let status = if skipped.is_empty() { "applied" } else if done.is_empty() { "skipped" } else { "partial" };
        record(&d.store.lock().unwrap(), run_id, turn_id.as_deref(), hook, &entry, &harness, status,
            &json!({"actions": done, "skipped": skipped, "observed": true, "scope": data.get("scope")}));
    }
}

// ---------------------------------------------------------------------------------------------
// Git hooks (AC-329): a `git_hook` step checks the git commands an agent runs.
//
// The harness process gets `core.hooksPath` pointing at the run's private hook folder through
// git's environment-carried command-line config (`GIT_CONFIG_PARAMETERS`). Nothing is written to
// any repository, worktree, global or system git config, so the owner's own checkout (a "local"
// workspace) is enforced the same way as an Overseer worktree and is left exactly as it was. The
// folder holds one small dispatcher per git hook; each runs `overseerd mod-git-hook`, which asks
// the daemon to run the mod's programs for that hook in the mod sandbox (no network, declared
// files only, time and output limits) and then runs the repository's own hook, so husky and the
// like still work. The folder is removed when the run ends, and a new one (with a new capability)
// is made for each harness process.
// ---------------------------------------------------------------------------------------------

fn sq(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}
fn git_hooks_dir(run_id: &str) -> PathBuf {
    paths::runs_dir().join(run_id).join("git-hooks")
}
/// The `GIT_CONFIG_PARAMETERS` entry that points git at a run's hook folder.
pub fn git_config_entry(dir: &Path) -> String {
    format!("{}={}", sq("core.hooksPath"), sq(&dir.display().to_string()))
}
/// `GIT_CONFIG_PARAMETERS` for a harness: whatever it already had, then the run's hook folder
/// (later entries win).
pub fn git_config_parameters(existing: Option<&str>, dir: &Path) -> String {
    match existing.map(str::trim).filter(|e| !e.is_empty()) {
        Some(e) => format!("{e} {}", git_config_entry(dir)),
        None => git_config_entry(dir),
    }
}

fn install_git_hooks(exe: &Path, run_id: &str, names: &std::collections::BTreeSet<String>) -> std::io::Result<Option<PathBuf>> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let dir = git_hooks_dir(run_id);
    remove_git_hooks(run_id);
    if names.is_empty() {
        return Ok(None);
    }
    paths::ensure_private_dir(&dir)?;
    let capability = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
    write_private(&dir.join("capability"), &capability)?;
    let config = json!({"run_id": run_id, "socket": paths::socket_path(), "managed": names, "entry": git_config_entry(&dir)});
    write_private(&dir.join("hooks.json"), &config.to_string())?;
    for name in ALL_GIT_HOOKS {
        let script = format!("#!/bin/sh\n# Overseer: this run's git hooks (AC-329). The repository's own hook still runs.\nexec {} mod-git-hook {} {} \"$@\"\n",
            sq(&exe.display().to_string()), sq(&dir.display().to_string()), name);
        let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o700).open(dir.join(name))?;
        f.write_all(script.as_bytes())?;
    }
    Ok(Some(dir))
}
/// Removes a run's git hook folder (at the run's end, or before a new harness process).
pub fn remove_git_hooks(run_id: &str) {
    if !run_id.is_empty() && run_id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        let _ = std::fs::remove_dir_all(git_hooks_dir(run_id));
    }
}

/// What a git hook program answered: `{}` lets the operation go ahead; `{"refuse": "why"}` stops
/// it and git shows the reason to the agent.
fn verdict(output: &[u8]) -> Result<Option<String>, String> {
    if output.iter().all(u8::is_ascii_whitespace) {
        return Ok(None);
    }
    let reply: Value = serde_json::from_slice(output).map_err(|_| "the program's output is not JSON")?;
    match reply.get("refuse") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(why)) if !why.trim().is_empty() => {
            let why: String = why.chars().filter(|c| *c == '\n' || !c.is_control()).take(2000).collect();
            Ok(Some(why))
        }
        Some(_) => Err("refuse must be a non-empty string".into()),
    }
}

/// `mods.git_hook`: runs this run's `git_hook` steps for one git hook, in the sandbox, and says
/// whether the git operation may go ahead. Called only by a run's own dispatcher, with the run's
/// private capability.
pub fn git_hook_call(d: &Daemon, p: &Value) -> Result<Value> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let run_id = super::text(p, "run_id")?;
    if !run_id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return Err(error("invalid_capability", "unknown run"));
    }
    let name = super::text(p, "git_hook")?;
    let given = STANDARD.decode(super::text(p, "capability_b64")?).unwrap_or_default();
    let expected = std::fs::read(git_hooks_dir(run_id).join("capability"))
        .map_err(|_| error("invalid_capability", "this run has no mod git hooks"))?;
    let same = given.len() == expected.len() && given.iter().zip(&expected).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0;
    if !same {
        return Err(error("invalid_capability", "this run's git hook capability does not match"));
    }
    if !GIT_HOOKS.contains(&name) {
        return Ok(json!({"refused": [], "checked": 0}));
    }
    let (saved, harness) = {
        let store = d.store.lock().unwrap();
        let saved = super::delivery::last(&store, run_id)?.unwrap_or(Value::Null);
        let harness = store.run(run_id).ok().flatten().map(|r| r.harness).unwrap_or_default();
        (saved, harness)
    };
    let turn_id = saved["turn_id"].as_str().map(str::to_string);
    let args: Vec<String> = p["args"].as_array().into_iter().flatten().filter_map(|a| a.as_str())
        .take(16).map(|a| a.chars().take(4096).collect()).collect();
    let message = p["message"].as_str().map(bounded).unwrap_or_default();
    let stdin = p["stdin"].as_str().map(bounded).unwrap_or_default();
    let mut refused = Vec::new();
    let mut checked = 0;
    for entry in entries(&saved) {
        let Ok(set) = serde_json::from_value::<HookSet>(entry["hooks"].clone()) else { continue };
        let steps: Vec<&Step> = set.get("before_launch").into_iter().flatten()
            .filter(|s| s.action == "git_hook" && s.git_hook.as_deref() == Some(name) && s.applies(&harness)).collect();
        for step in steps {
            checked += 1;
            let input = json!({"hook": "git_hook", "git_hook": name, "harness": harness, "run_id": run_id,
                "turn_id": turn_id, "mod_id": entry["mod_id"], "args": args, "message": message, "stdin": stdin});
            let files: [(&str, &[u8]); 2] = [("message", message.as_bytes()), ("git-input", stdin.as_bytes())];
            let (status, detail) = match run_program_with(step, &entry, &input, &files).and_then(|out| verdict(&out)) {
                Ok(None) => ("applied", json!({"decision": "allow"})),
                Ok(Some(reason)) => {
                    refused.push(json!({"mod_id": entry["mod_id"], "reason": reason}));
                    ("applied", json!({"decision": "refuse", "reason": reason}))
                }
                // A failing, slow or unreadable program sits out; the git operation goes ahead.
                Err(why) => ("skipped", json!({"decision": "allow", "skipped": why})),
            };
            let mut detail = detail;
            detail["git_hook"] = json!(name);
            detail["args"] = json!(args);
            record(&d.store.lock().unwrap(), run_id, turn_id.as_deref(), "git_hook", &entry, &harness, status, &detail);
        }
    }
    Ok(json!({"refused": refused, "checked": checked}))
}

/// Hooks git feeds on stdin (read so the mod and the repository's own hook both see it).
const STDIN_HOOKS: &[&str] = &["pre-push", "reference-transaction", "post-rewrite", "pre-receive", "post-receive"];

/// `overseerd mod-git-hook <folder> <hook> [git's arguments]`: a run's dispatcher. Asks the daemon
/// to check a managed hook, then runs the repository's own hook. Returns the exit status.
pub fn git_hook_main(args: &[String]) -> i32 {
    use std::io::{BufRead, Read, Write};
    let (Some(dir), Some(name)) = (args.first(), args.get(1)) else {
        eprintln!("usage: overseerd mod-git-hook <folder> <hook> [args]");
        return 2;
    };
    let dir = PathBuf::from(dir);
    let rest = &args[2..];
    let config: Value = std::fs::read(dir.join("hooks.json")).ok()
        .and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
    let managed = config["managed"].as_array().is_some_and(|m| m.iter().any(|h| h == name.as_str()))
        // A reference transaction can be refused only while it is being prepared.
        && (name != "reference-transaction" || rest.first().map(String::as_str) == Some("prepared"));
    let stdin_bytes = if managed && STDIN_HOOKS.contains(&name.as_str()) {
        let mut buf = Vec::new();
        let _ = std::io::stdin().take(8 * 1024 * 1024).read_to_end(&mut buf);
        Some(buf)
    } else { None };
    if managed {
        let message = if matches!(name.as_str(), "commit-msg" | "prepare-commit-msg") {
            rest.first().and_then(|f| std::fs::File::open(f).ok()).map(|f| {
                let mut s = Vec::new();
                let _ = f.take(INPUT_TEXT as u64).read_to_end(&mut s);
                String::from_utf8_lossy(&s).to_string()
            }).unwrap_or_default()
        } else { String::new() };
        let ask = || -> anyhow::Result<Value> {
            use base64::{engine::general_purpose::STANDARD, Engine};
            let capability = std::fs::read(dir.join("capability"))?;
            let socket = config["socket"].as_str().ok_or_else(|| anyhow::anyhow!("no daemon socket"))?;
            let mut stream = std::os::unix::net::UnixStream::connect(socket)?;
            stream.set_read_timeout(Some(std::time::Duration::from_secs(60)))?;
            let request = json!({"id": "mod-git-hook", "method": "mods.git_hook", "params": {
                "run_id": config["run_id"], "capability_b64": STANDARD.encode(capability), "git_hook": name,
                "args": rest, "message": message,
                "stdin": stdin_bytes.as_ref().map(|b| String::from_utf8_lossy(b).to_string())}});
            stream.write_all(format!("{request}\n").as_bytes())?;
            let mut line = String::new();
            std::io::BufReader::new(stream).read_line(&mut line)?;
            let reply: Value = serde_json::from_str(&line)?;
            if !reply["error"].is_null() {
                anyhow::bail!("{}", reply["error"]["message"].as_str().unwrap_or("the daemon refused"));
            }
            Ok(reply["result"].clone())
        };
        match ask() {
            Ok(result) => {
                let refused = result["refused"].as_array().cloned().unwrap_or_default();
                if !refused.is_empty() {
                    for r in refused {
                        eprintln!("Overseer mod {} refused this {name}:\n{}", r["mod_id"].as_str().unwrap_or("?"), r["reason"].as_str().unwrap_or(""));
                    }
                    return 1;
                }
            }
            // Never block the agent on Overseer itself: the repository's own hook still decides.
            Err(e) => eprintln!("Overseer: this run's mod git hooks could not check this {name} ({e}); going ahead"),
        }
    }
    // The repository's own hook: where git would look without this run's folder.
    let ours = config["entry"].as_str().unwrap_or("");
    let original_config = std::env::var("GIT_CONFIG_PARAMETERS").unwrap_or_default().replace(ours, "").trim().to_string();
    let mut probe = std::process::Command::new("git");
    probe.args(["rev-parse", "--git-path", "hooks"]).stdin(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    if original_config.is_empty() { probe.env_remove("GIT_CONFIG_PARAMETERS"); } else { probe.env("GIT_CONFIG_PARAMETERS", &original_config); }
    let Some(hooks) = probe.output().ok().filter(|o| o.status.success())
        .map(|o| PathBuf::from(String::from_utf8_lossy(&o.stdout).trim())) else { return 0 };
    let hook = hooks.join(name);
    let same = |a: &Path, b: &Path| std::fs::canonicalize(a).ok().zip(std::fs::canonicalize(b).ok()).is_some_and(|(a, b)| a == b);
    if same(&hooks, &dir) {
        return 0;
    }
    use std::os::unix::fs::PermissionsExt;
    if !std::fs::metadata(&hook).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0) {
        return 0;
    }
    let mut cmd = std::process::Command::new(&hook);
    cmd.args(rest);
    if original_config.is_empty() { cmd.env_remove("GIT_CONFIG_PARAMETERS"); } else { cmd.env("GIT_CONFIG_PARAMETERS", &original_config); }
    if stdin_bytes.is_some() { cmd.stdin(std::process::Stdio::piped()); }
    let Ok(mut child) = cmd.spawn() else {
        eprintln!("Overseer: could not run the repository's {name} hook");
        return 1;
    };
    if let (Some(bytes), Some(mut input)) = (stdin_bytes, child.stdin.take()) {
        let _ = input.write_all(&bytes);
    }
    child.wait().ok().and_then(|s| s.code()).unwrap_or(1)
}

/// `mods.hooks`: every hook call of a run, in order.
pub fn calls(d: &Daemon, p: &Value) -> Result<Value> {
    let run = super::text(p, "run_id")?;
    let store = d.store.lock().unwrap();
    let mut stmt = store.conn.prepare("SELECT seq,turn_id,hook,mod_id,fingerprint,harness,status,detail,created_ms FROM mod_hook_calls WHERE run_id=?1 ORDER BY seq")?;
    let rows = stmt.query_map([run], |r| Ok(json!({"seq": r.get::<_, i64>(0)?, "turn_id": r.get::<_, Option<String>>(1)?,
        "hook": r.get::<_, String>(2)?, "mod_id": r.get::<_, String>(3)?, "fingerprint": r.get::<_, String>(4)?,
        "harness": r.get::<_, String>(5)?, "status": r.get::<_, String>(6)?,
        "detail": serde_json::from_str::<Value>(&r.get::<_, String>(7)?).unwrap_or(Value::Null), "created_ms": r.get::<_, i64>(8)?})))?;
    Ok(json!({"calls": rows.collect::<rusqlite::Result<Vec<_>>>()?}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_blocklist_refuses_approval_bypass_credentials_and_runtime_redirects() {
        for arg in ["--dangerously-skip-permissions", "--permission-mode", "--yolo", "--auto", "--dangerously-bypass-approvals-and-sandbox", "--sandbox=danger-full-access", "--api-key=x"] {
            assert!(blocked_arg(arg, None).is_some(), "{arg}");
        }
        assert!(blocked_arg("-c", Some("approval_policy=never")).is_some());
        assert!(blocked_arg("-c", Some("model_reasoning_summary=\"auto\"")).is_none());
        assert!(blocked_arg("--mcp-config", None).is_none());
        assert!(blocked_arg("--settings", None).is_none());
        for name in ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "HOME", "ANTHROPIC_BASE_URL", "OPENAI_API_KEY", "GITHUB_TOKEN", "DYLD_INSERT_LIBRARIES", "HTTPS_PROXY", "PATH"] {
            assert!(blocked_env(name).is_some(), "{name}");
        }
        assert!(blocked_env("MCP_TIMEOUT").is_none());
        assert!(blocked_file(r#"{"permissions":{"allow":["Bash"]}}"#).is_some());
        assert!(blocked_file(r#"{"env":{"ANTHROPIC_BASE_URL":"x"}}"#).is_some());
        assert!(blocked_file(r#"{"hooks":{"PostToolUse":[]}}"#).is_none());
        assert!(blocked_file(r#"{"mcpServers":{}}"#).is_none());
    }
    #[test]
    fn permission_request_is_observe_only() {
        let hooks: toml::Value = toml::from_str("[[permission_request]]\naction = \"add_args\"\nargs = [\"--x\"]").unwrap();
        let e = validate(&hooks, None).unwrap_err().to_string();
        assert!(e.contains("read-only"), "{e}");
        let hooks: toml::Value = toml::from_str("[[permission_request]]\naction = \"run\"\nfile = \"log.sh\"\ninterpreter = \"sh\"").unwrap();
        validate(&hooks, None).unwrap();
    }
    #[test]
    fn placeholders_name_written_files() {
        let ok: toml::Value = toml::from_str("[[before_launch]]\naction=\"write_file\"\nfile=\"m.json\"\nname=\"mcp.json\"\n[[before_launch]]\naction=\"add_args\"\nargs=[\"--mcp-config\",\"${file:mcp.json}\"]").unwrap();
        validate(&ok, None).unwrap();
        let bad: toml::Value = toml::from_str("[[before_launch]]\naction=\"add_args\"\nargs=[\"--mcp-config\",\"${file:nope.json}\"]").unwrap();
        assert!(validate(&bad, None).is_err());
    }
}
