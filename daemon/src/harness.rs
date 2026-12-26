//! What each harness reports through one interface. For now: account status.

use crate::adapters;
use crate::daemon::{codex_identity, fingerprint, now, run_with_env, strip_ansi, Daemon, ACTIVE};
use crate::redact::redact;
use crate::store::Profile;
use anyhow::Result;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// An account's sign-in as its harness reports it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AccountStatus {
    /// Email and plan when read just now.
    SignedIn {
        email: Option<String>,
        plan: Option<String>,
    },
    /// Claude Code manages this login and bills outside the subscription pool.
    ManualOnly,
    /// Said in a typed harness field.
    SignedOut,
    /// No sign-in found, with no typed signed-out field.
    NotSignedIn,
    Unknown,
}

impl AccountStatus {
    /// The `logged_in` value clients see.
    pub fn logged_in(&self) -> Value {
        match self {
            Self::SignedIn { .. } | Self::ManualOnly => json!(true),
            Self::SignedOut | Self::NotSignedIn => json!(false),
            Self::Unknown => Value::Null,
        }
    }

    /// From a status answer no reporter made (off, deferred, not installed).
    pub fn from_logged_in(logged_in: &Value) -> Self {
        match logged_in.as_bool() {
            Some(true) => Self::SignedIn { email: None, plan: None },
            Some(false) => Self::NotSignedIn,
            None => Self::Unknown,
        }
    }
}

/// What a reporter reads with.
pub struct Probe<'a> {
    pub daemon: &'a Daemon,
    pub profile: &'a Profile,
    pub program: &'a Path,
    pub env: &'a BTreeMap<String, String>,
    pub deadline: Instant,
}

pub trait Reporter {
    /// Reads the account's status; adds its details (method, detail, identity) to `out`.
    fn account_status(&self, probe: &Probe, out: &mut Value) -> Result<AccountStatus>;

    /// Whether it can report `SignedOut`.
    fn reports_signed_out(&self) -> bool {
        false
    }
}

/// A harness, composed of its reporter.
pub struct Harness {
    reporter: Option<Box<dyn Reporter>>,
}

impl Harness {
    pub fn of(profile: &Profile) -> Self {
        let reporter: Option<Box<dyn Reporter>> = match profile.harness.as_str() {
            "codex" => Some(Box::new(Codex)),
            "claude" => Some(Box::new(Claude)),
            "antigravity" => Some(Box::new(Antigravity)),
            "opencode" => Some(Box::new(OpenCode)),
            _ => None,
        };
        Self { reporter }
    }

    pub fn reporter(&self) -> Option<&dyn Reporter> {
        self.reporter.as_deref()
    }
}

/// Last Codex `account/read` per profile: when, and for which login.
static CODEX_ACCOUNT_READS: OnceLock<Mutex<HashMap<String, (i64, String)>>> = OnceLock::new();

struct Codex;

impl Reporter for Codex {
    fn account_status(&self, p: &Probe, out: &mut Value) -> Result<AccountStatus> {
        let (d, id, program, env) = (p.daemon, p.profile.id.as_str(), p.program, p.env);
        let (code, text) = run_with_env(program, &["login", "status"], env)?;
        let mut logged = code == 0 && text.contains("Logged in");
        out["method"] = json!(if text.contains("ChatGPT") {
            "chatgpt-account"
        } else if text.contains("API key") {
            "api-key (not allowed by Overseer)"
        } else {
            "none"
        });
        out["detail"] = json!(redact(text.trim()));
        let home = env
            .get("CODEX_HOME")
            .cloned()
            .unwrap_or_else(|| format!("{}/.codex", std::env::var("HOME").unwrap_or_default()));
        if let Some(identity) = codex_identity(Path::new(&home).join("auth.json").as_path()) {
            out["identity"] = identity;
        }
        if text.contains("API key") {
            logged = false;
            out["detail"] = json!("This profile uses an API key. Overseer requires ChatGPT account login.");
        }
        if !logged {
            CODEX_ACCOUNT_READS.get_or_init(Default::default).lock().unwrap().remove(id);
            d.record_account(id, None, None)?;
            return Ok(AccountStatus::NotSignedIn);
        }
        // Never read while this profile's agent runs; read again on a new login or after ten minutes.
        let busy = d
            .store
            .lock()
            .unwrap()
            .runs()?
            .iter()
            .any(|r| r.profile_id.as_deref() == Some(id) && ACTIVE.contains(&r.status.as_str()));
        let who = out["identity"]["account_fingerprint"].as_str().unwrap_or_default().to_string() + out["identity"]["plan"].as_str().unwrap_or_default();
        let fresh = {
            let mut seen = CODEX_ACCOUNT_READS.get_or_init(Default::default).lock().unwrap();
            let fresh = seen.get(id).is_some_and(|(at, was)| *was == who && now() - at < 10 * 60 * 1000);
            if !fresh && !busy {
                seen.insert(id.to_string(), (now(), who));
            }
            fresh
        };
        if busy || fresh {
            return Ok(AccountStatus::SignedIn { email: None, plan: None });
        }
        let mut full = adapters::base_env(&program.display().to_string());
        full.extend(env.clone());
        let read = crate::auto_collect::codex_account(program, &full, &adapters::neutral_dir(), Duration::from_secs(5));
        let plan = out["identity"]["plan"].as_str().map(str::to_string);
        let (email, plan) = match read {
            Ok(account) => (
                account["email"].as_str().map(str::to_string),
                account["planType"].as_str().map(str::to_string).or(plan),
            ),
            Err(_) => (None, plan),
        };
        d.record_account(id, email.as_deref(), plan.as_deref())?;
        Ok(AccountStatus::SignedIn { email, plan })
    }
}

/// Claude Code's last `auth status --json` per profile: when, its sign-in files' digest, the answer.
static CLAUDE_SIGN_IN_READS: OnceLock<Mutex<HashMap<String, (i64, u64, Value)>>> = OnceLock::new();
const CLAUDE_SIGN_IN_FRESH_MS: i64 = 30_000;

/// Drops a profile's cached sign-in answer.
pub(crate) fn forget_sign_in(profile_id: &str) {
    CLAUDE_SIGN_IN_READS.get_or_init(Default::default).lock().unwrap().remove(profile_id);
}

/// Drops every cached read of an account that was removed.
pub(crate) fn forget_account(profile_id: &str) {
    forget_sign_in(profile_id);
    CODEX_ACCOUNT_READS.get_or_init(Default::default).lock().unwrap().remove(profile_id);
}

/// Digest of the names, sizes and change times of Claude Code's sign-in files (never their contents).
fn claude_sign_in_files(env: &BTreeMap<String, String>) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut digest = std::collections::hash_map::DefaultHasher::new();
    let folder = env
        .get("CLAUDE_CONFIG_DIR")
        .filter(|d| !d.is_empty())
        .map(std::path::PathBuf::from)
        .or_else(|| {
            env.get("HOME")
                .cloned()
                .or_else(|| std::env::var("HOME").ok())
                .map(|h| Path::new(&h).join(".claude"))
        });
    let mut seen: Vec<(std::ffi::OsString, u64, Option<std::time::SystemTime>)> = folder
        .iter()
        .filter_map(|dir| std::fs::read_dir(dir).ok())
        .flatten()
        .flatten()
        .filter_map(|entry| {
            entry
                .metadata()
                .ok()
                .filter(|m| m.is_file())
                .map(|m| (entry.file_name(), m.len(), m.modified().ok()))
        })
        .collect();
    if let Some(record) = crate::accounts::claude_json_path(env) {
        let meta = std::fs::metadata(&record).ok();
        seen.push((
            record.into_os_string(),
            meta.as_ref().map_or(0, |m| m.len()),
            meta.and_then(|m| m.modified().ok()),
        ));
    }
    seen.sort();
    seen.hash(&mut digest);
    digest.finish()
}

/// Maps Claude Code's `auth status --json` answer; `record_plan` reads the plan from its account record.
fn claude_status(parsed: &Value, record_plan: impl FnOnce() -> Option<String>, out: &mut Value) -> AccountStatus {
    // Only Claude subscription sessions can supply a plan or authorize automatic selection.
    let method = parsed["authMethod"].as_str();
    let key = matches!(method, Some("api_key" | "api-key" | "apiKey" | "apiKeyHelper"));
    let console = method == Some("console");
    if !crate::auto_collect::claude_subscription(parsed) {
        out["method"] = json!(if key { "api-key" } else if console { "console" } else { "other" });
        if parsed["loggedIn"] == true {
            out["manual_only"] = json!(true);
            out["detail"] = json!("Select this Claude Code profile manually. Separate usage charges may apply.");
            return AccountStatus::ManualOnly;
        }
        return if parsed["loggedIn"] == false { AccountStatus::SignedOut } else { AccountStatus::NotSignedIn };
    }
    out["method"] = json!("claude.ai");
    let who = ["email", "emailAddress", "accountUuid", "orgId"]
        .iter()
        .filter_map(|k| parsed[*k].as_str())
        .collect::<Vec<_>>()
        .join("|");
    if !who.is_empty() {
        out["identity"] = json!({"fingerprint": fingerprint(&who), "plan": parsed["subscriptionType"].clone()});
    }
    let email = parsed["email"].as_str().or(parsed["emailAddress"].as_str()).map(str::to_string);
    let plan = record_plan().or_else(|| crate::auto_collect::bounded_plan(parsed.get("subscriptionType")));
    AccountStatus::SignedIn { email, plan }
}

struct Claude;

impl Reporter for Claude {
    fn account_status(&self, p: &Probe, out: &mut Value) -> Result<AccountStatus> {
        let (id, env) = (p.profile.id.as_str(), p.env);
        let files = claude_sign_in_files(env);
        let cached = CLAUDE_SIGN_IN_READS
            .get_or_init(Default::default)
            .lock()
            .unwrap()
            .get(id)
            .filter(|(at, was, _)| now() - at < CLAUDE_SIGN_IN_FRESH_MS && *was == files)
            .map(|(_, _, value)| value.clone());
        let parsed = match cached {
            Some(value) => value,
            None => {
                let mut value = crate::auto_collect::claude_auth_metadata(p.program, env, p.deadline.saturating_duration_since(Instant::now()))?;
                // Keep only the fields used here. Never cache arbitrary CLI output or stderr.
                if let Some(fields) = value.as_object_mut() {
                    fields.retain(|key, _| matches!(key.as_str(), "loggedIn" | "authMethod" | "apiKeySource"
                        | "email" | "emailAddress" | "accountUuid" | "orgId" | "subscriptionType"));
                }
                // The CLI may have read the old identity just before a sign-in
                // change. Key its answer to the files observed before launch, so
                // a change during the read makes the next check probe again.
                CLAUDE_SIGN_IN_READS
                    .get_or_init(Default::default)
                    .lock()
                    .unwrap()
                    .insert(id.to_string(), (now(), files, value.clone()));
                value
            }
        };
        let record_plan = || crate::accounts::claude_json_path(env).and_then(|path| crate::accounts::claude_plan_display(&path));
        let status = claude_status(&parsed, record_plan, out);
        match &status {
            AccountStatus::SignedIn { email, plan } => p.daemon.record_account(id, email.as_deref(), plan.as_deref())?,
            AccountStatus::NotSignedIn => p.daemon.record_account(id, None, None)?,
            _ => {}
        }
        Ok(status)
    }

    fn reports_signed_out(&self) -> bool {
        true
    }
}

struct Antigravity;

impl Reporter for Antigravity {
    fn account_status(&self, p: &Probe, out: &mut Value) -> Result<AccountStatus> {
        // agy's probe makes no turn; an unclear answer (offline) keeps the last one.
        let (d, id) = (p.daemon, p.profile.id.as_str());
        let key = format!("antigravity.signed_in.{id}");
        if let Some(account) = Daemon::antigravity_home(p.profile) {
            account.unlock()?;
        }
        let mut full = adapters::base_env(&p.program.display().to_string());
        full.extend(p.env.clone());
        let bridge = std::env::current_exe()?;
        let probe = crate::antigravity::probe(&bridge, p.program, &full, Duration::from_secs(20));
        let mut tier = None;
        if let Some(catalog) = &probe.catalog {
            crate::continuity::meta_set(d, &format!("antigravity.catalog.{id}"), &catalog.to_string())?;
            tier = catalog["tier"].as_str().map(str::to_string);
            d.record_account(id, None, tier.as_deref())?;
        }
        let seen = match probe.sign_in {
            crate::antigravity::SignIn::In => Some(true),
            crate::antigravity::SignIn::Out => Some(false),
            crate::antigravity::SignIn::Unknown => None,
        };
        if let Some(signed_in) = seen {
            crate::continuity::meta_set(d, &key, if signed_in { "1" } else { "0" })?;
        }
        let logged_in = seen.or_else(|| crate::continuity::meta_get(d, &key).map(|v| v == "1"));
        out["method"] = json!("antigravity-sign-in");
        if seen.is_none() {
            out["deferred"] = json!(true);
        }
        out["detail"] = json!(match (seen, logged_in) {
            (Some(true), _) if p.profile.is_system => "Signed in with Antigravity's own sign-in on this computer.",
            (Some(true), _) => "Signed in with Antigravity's own sign-in, in this account's own folder.",
            (Some(false), _) => "Not signed in.",
            (None, Some(_)) => "Antigravity did not answer just now; this is its last answer.",
            (None, None) => "Antigravity has not said yet whether it is signed in.",
        });
        Ok(match logged_in {
            Some(true) => AccountStatus::SignedIn { email: None, plan: tier },
            Some(false) => AccountStatus::NotSignedIn,
            None => AccountStatus::Unknown,
        })
    }
}

struct OpenCode;

impl Reporter for OpenCode {
    fn account_status(&self, p: &Probe, out: &mut Value) -> Result<AccountStatus> {
        // Local models only: nothing to sign in to. The read opens OpenCode's database, serialized with launches.
        let mut full = adapters::base_env(&p.program.display().to_string());
        full.extend(p.env.clone());
        let output = crate::auto_collect::opencode_profile_output(p.program, &full, &adapters::neutral_dir(), &["auth", "list"], p.deadline)?;
        let clean = strip_ansi(&String::from_utf8_lossy(&output));
        let count = clean.lines().find_map(|l| {
            l.trim()
                .trim_start_matches('└')
                .trim()
                .strip_suffix(" credentials")
                .and_then(|n| n.trim().parse::<i64>().ok())
        });
        out["local_only"] = json!(true);
        out["credentials"] = json!(count);
        out["detail"] = json!(adapters::OPENCODE_LOCAL_ONLY);
        Ok(AccountStatus::SignedIn { email: None, plan: None })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(answer: Value) -> AccountStatus {
        claude_status(&answer, || Some("Ultra".into()), &mut json!({}))
    }

    #[test]
    fn claude_auth_status_maps_to_account_status() {
        let signed_in = map(json!({"loggedIn": true, "authMethod": "claude.ai", "email": "sam@work.example", "subscriptionType": "max"}));
        assert_eq!(
            signed_in,
            AccountStatus::SignedIn {
                email: Some("sam@work.example".into()),
                plan: Some("Ultra".into())
            }
        );
        let recorded: Value = serde_json::from_str(include_str!("../../fixtures/claude-config/auth-status-signed-out-2.1.332.json")).unwrap();
        assert_eq!(map(recorded), AccountStatus::SignedOut);
        assert_eq!(map(json!({"loggedIn": true, "authMethod": "api_key"})), AccountStatus::ManualOnly);
        assert_eq!(map(json!({"loggedIn": true, "authMethod": "console"})), AccountStatus::ManualOnly);
        assert_eq!(map(json!({"loggedIn": true})), AccountStatus::ManualOnly);
        assert_eq!(map(json!({"loggedIn": false, "authMethod": "api_key"})), AccountStatus::SignedOut);
        assert_eq!(map(Value::Null), AccountStatus::NotSignedIn);
    }

    #[test]
    fn logged_in_follows_the_status() {
        assert_eq!(AccountStatus::SignedOut.logged_in(), json!(false));
        assert_eq!(AccountStatus::NotSignedIn.logged_in(), json!(false));
        assert_eq!(AccountStatus::Unknown.logged_in(), Value::Null);
        assert_eq!(AccountStatus::from_logged_in(&json!(true)), AccountStatus::SignedIn { email: None, plan: None });
    }
}
