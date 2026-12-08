//! Simple account governance (AC-46, docs/rfcs/account-governance.md). Accounts are the
//! existing profiles viewed by provider: a provider issues the login, an account is a named
//! login with its own credential folder (fixed) or the desktop app's login (follows the app).
//! Account login only: no API keys, and API-key logins show as not usable.

use crate::adapters;
use crate::daemon::{now, Daemon, ACTIVE};
use crate::paths;
use crate::store::Profile;
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};

pub fn provider_of(harness: &str) -> &'static str {
    match harness {
        "codex" | "codex-app" => "openai",
        "claude" => "anthropic",
        "opencode" | "opencode-serve" => "local",
        "gemini" => "google",
        "antigravity" => "antigravity",
        _ => "none",
    }
}

fn harness_for(provider: &str) -> Option<&'static str> {
    match provider {
        "openai" => Some("codex"),
        "anthropic" => Some("claude"),
        "local" => Some("opencode"),
        "google" => Some("gemini"),
        "antigravity" => Some("antigravity"),
        _ => None,
    }
}

pub fn providers() -> Value {
    // A pinned tool counts as there: the daemon installs it by itself, and its agents wait for it.
    let installed = |h: &str| adapters::resolve_program(h).is_some() || crate::harness_pins::pinned(h).is_some();
    json!([
        {"id": "openai", "label": "OpenAI / ChatGPT", "harnesses": ["codex", "codex-app"], "available": installed("codex"),
         "sign_in": "ChatGPT sign-in in the browser, or a device code", "why": if installed("codex") { Value::Null } else { json!("Codex CLI is not installed") }},
        {"id": "anthropic", "label": "Anthropic / Claude", "harnesses": ["claude"], "available": installed("claude"),
         "sign_in": "Claude account sign-in (claude auth login)", "why": if installed("claude") { Value::Null } else { json!("Claude Code is not installed") }},
        {"id": "local", "label": "OpenCode (local models)", "harnesses": ["opencode", "opencode-serve"], "available": installed("opencode"),
         "sign_in": "none: local providers and mocks", "why": if installed("opencode") { Value::Null } else { json!("OpenCode is not installed") }},
        {"id": "google", "label": "Google / Gemini", "harnesses": ["gemini"], "available": installed("gemini"),
         "sign_in": "Gemini CLI's own sign-in in this account's folder: Sign in with Google (Gemini Code Assist Standard or Enterprise) or Vertex AI. A personal Google AI Pro or Ultra plan cannot be used: Google serves it only in its own Antigravity apps.",
         "why": if installed("gemini") { Value::Null } else { json!("Gemini CLI is not installed (npm install -g @google/gemini-cli)") }},
        {"id": "antigravity", "label": "Google / Antigravity", "harnesses": ["antigravity"], "available": installed("antigravity"),
         "sign_in": "Antigravity's own sign-in with Google, in this account's own folder. Google AI Pro and Ultra plans work here.",
         "why": if installed("antigravity") { Value::Null } else { json!("Overseer has no Antigravity CLI for this Mac") }},
        {"id": "devin", "label": "Devin", "harnesses": [], "available": false, "why": "Devin has no account-login CLI yet (only API keys, which Overseer does not use)"},
    ])
}

/// A harness's existing sign-in on this computer is named by the account it is signed in to, its
/// shortened email, like any other account (no hard-coded "Mac's default
/// login"); before it is signed in it reads "Not signed in". Whose sign-in it is goes in the tooltip.
pub const NOT_SIGNED_IN: &str = "Not signed in";
pub const COMPUTER_SIGN_IN: &str = "This computer's sign-in";


/// An email as every surface shows it (AC-235): the local part cut to three letters,
/// "sam…@work.example". Anything that is not a plain address is not shown at all.
pub fn short_email(email: &str) -> Option<String> {
    let email = email.trim();
    let (local, domain) = email.rsplit_once('@')?;
    if local.is_empty() || domain.is_empty() || email.len() > 256 || !domain.contains('.')
        || email.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    let kept: String = local.chars().take(3).collect();
    let cut = local.chars().count() > 3;
    Some(format!("{kept}{}@{}", if cut { "…" } else { "" }, domain.to_ascii_lowercase()))
}

/// A plan as the owner reads it: "Max", "Team", "Pro Lite", never `pro_lite`.
pub fn plan_words(plan: &str) -> Option<String> {
    let words: Vec<String> = plan.split(|c: char| c == '_' || c == '-' || c.is_whitespace()).filter(|w| !w.is_empty())
        .map(|w| { let mut c = w.chars(); c.next().map(|f| f.to_uppercase().collect::<String>() + &c.as_str().to_ascii_lowercase()).unwrap_or_default() })
        .collect();
    (!words.is_empty() && plan.len() <= 40).then(|| words.join(" "))
}

/// Where Claude Code keeps an account's own record (`.claude.json`): in its `CLAUDE_CONFIG_DIR`,
/// or, for this computer's own sign-in with none set, in the home folder.
pub fn claude_json_path(env: &std::collections::BTreeMap<String, String>) -> Option<std::path::PathBuf> {
    match env.get("CLAUDE_CONFIG_DIR").filter(|d| !d.is_empty()) {
        Some(dir) => Some(std::path::Path::new(dir).join(".claude.json")),
        None => env.get("HOME").cloned().or_else(|| std::env::var("HOME").ok()).filter(|h| !h.is_empty())
            .map(|home| std::path::Path::new(&home).join(".claude.json")),
    }
}

/// The plan Claude Code itself names for an account (an Ultra account's `claude auth status`
/// says only `"subscriptionType": "max"`): `oauthAccount.planDisplayName` in its saved account
/// record, a typed field read as it is. A short plain name, else None (the caller falls back to
/// `subscriptionType`). Nothing else in the file is kept.
pub fn claude_plan_display(path: &std::path::Path) -> Option<String> {
    let file = std::fs::File::open(path).ok()?;
    if file.metadata().ok()?.len() > 16 * 1024 * 1024 { return None; }
    let record: Value = serde_json::from_reader(std::io::BufReader::new(file)).ok()?;
    record["oauthAccount"]["planDisplayName"].as_str().map(str::trim)
        .filter(|plan| !plan.is_empty() && plan.chars().count() <= 40
            && plan.chars().all(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '+')))
        .map(str::to_string)
}

/// The provider an account signs in to, as its own name: Claude, ChatGPT.
pub fn provider_words(harness: &str) -> &'static str {
    match harness {
        "claude" => "Claude",
        "codex" | "codex-app" => "ChatGPT",
        "opencode" | "opencode-serve" => "OpenCode",
        "gemini" => "Gemini",
        "antigravity" => "Antigravity",
        _ => "Account",
    }
}

/// How every surface names the account an agent runs on (AC-235): the provider and its plan,
/// the email with its local part shortened, and the account's own name. This computer's own
/// sign-in is named by its email while signed in, else by its provider ("Not signed in"), with
/// "This computer's sign-in" as its `tip`. `short` leaves out the name when the email already says it.
pub fn shown(p: &Profile, email: Option<&str>, plan: Option<&str>) -> Value {
    let provider = provider_words(&p.harness);
    let plan = plan.and_then(plan_words);
    let email = email.filter(|e| !e.is_empty());
    // Every account is named by its own label, this computer's sign-in too.
    let who = p.name.clone();
    // A plan that already names its provider ("Antigravity Starter Quota") is shown as it is.
    let head = match &plan {
        Some(plan) if plan.starts_with(&format!("{provider} ")) => plan.clone(),
        Some(plan) => format!("{provider} {plan}"),
        None => provider.to_string(),
    };
    let mut parts = vec![head.clone()];
    for part in [email.map(str::to_string), Some(who.clone())].into_iter().flatten() {
        if !parts.contains(&part) { parts.push(part); }
    }
    let label = parts.join(" · ");
    let short = match email.map(str::to_string).unwrap_or_else(|| who.clone()) { tail if tail == head => head.clone(), tail => format!("{head} · {tail}") };
    let tip = if p.is_system { json!(COMPUTER_SIGN_IN) } else { Value::Null };
    json!({"provider": provider, "plan": plan, "email": email, "default": p.is_system, "name": who, "label": label, "short": short, "tip": tip})
}

fn follows(p: &Profile) -> Option<&'static str> {
    if !p.is_system { return None; }
    Some(match p.harness.as_str() { "codex" => "the ChatGPT / Codex app login (~/.codex)", "claude" => "the Claude app login (~/.claude)", "antigravity" => "Antigravity's own sign-in (the agy CLI, kept in the Keychain)", _ => "OpenCode's own configuration" })
}

/// How a Gemini account is signed in, read from its own `GEMINI_CLI_HOME` (`dir`) without
/// reading any credential: the method Gemini CLI saved in its settings, whether its sign-in file
/// exists, and the active Google account's address from `google_accounts.json`. An API key is
/// shown as not usable (account login only).
pub fn gemini_sign_in(dir: &std::path::Path) -> Value {
    let gemini = dir.join(".gemini");
    let settings: Value = std::fs::read(gemini.join("settings.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
    let method = settings["security"]["auth"]["selectedType"].as_str().or(settings["selectedAuthType"].as_str()).unwrap_or("").to_string();
    let email = std::fs::read(gemini.join("google_accounts.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|v| v["active"].as_str().map(str::to_string));
    let has_google = gemini.join("oauth_creds.json").is_file();
    let (logged_in, detail) = match method.as_str() {
        "oauth-personal" if has_google => (true, "Signed in with Google (Gemini Code Assist)".to_string()),
        "oauth-personal" => (false, "Sign in with Google was chosen but not finished".to_string()),
        // The account's own gcloud folder (CLOUDSDK_CONFIG, beside its Gemini folder).
        "vertex-ai" if dir.parent().is_some_and(|p| p.join("gcloud/application_default_credentials.json").is_file()) =>
            (true, "Vertex AI (application default credentials in this account's folder)".to_string()),
        "vertex-ai" => (false, "Vertex AI was chosen; run gcloud auth application-default login in this account's sign-in terminal".to_string()),
        "gemini-api-key" => (false, "This account uses a Gemini API key. Overseer runs Gemini only on Gemini Code Assist or Vertex AI.".to_string()),
        "" => (false, "Not signed in".to_string()),
        other => (false, format!("Gemini CLI's sign-in method {other} is not one Overseer uses")),
    };
    json!({"logged_in": logged_in, "method": if method.is_empty() { Value::Null } else { json!(method) }, "detail": detail,
           "email": if logged_in { email.map(Value::from).unwrap_or(Value::Null) } else { Value::Null }})
}

/// Signs a Gemini account out: removes Gemini CLI's own sign-in files from the account's folder,
/// nothing else. True when there was something to remove.
pub fn gemini_sign_out(dir: &std::path::Path) -> Result<bool> {
    let mut removed = false;
    for name in ["oauth_creds.json", "google_accounts.json"] {
        let path = dir.join(".gemini").join(name);
        if path.is_file() {
            std::fs::remove_file(&path)?;
            removed = true;
        }
    }
    Ok(removed)
}

impl Daemon {
    pub fn account_list(&self) -> Result<Value> {
        let store = self.store.lock().unwrap();
        let runs = store.runs()?;
        // Codex OSS needs a private CODEX_HOME internally, but it is the same
        // Continuity local-model choice as `local-ollama`, not another account.
        let list: Vec<Value> = store.profiles()?.into_iter()
            .filter(|p| p.id != crate::continuity::LOCAL_CODEX_PROFILE)
            .map(|p| {
            let used = runs.iter().filter(|r| r.profile_id.as_deref() == Some(&p.id)).map(|r| r.created_ms).max();
            let active = runs.iter().any(|r| r.profile_id.as_deref() == Some(&p.id) && ACTIVE.contains(&r.status.as_str()));
            let harnesses: Vec<&str> = match p.harness.as_str() { "codex" => vec!["codex", "codex-app"], h => vec![h] };
            // Its group (AC-308), its own switch, and why it can't be used now (AC-313, AC-324).
            let status = crate::account_groups::account_status(&store.conn, &p.id).unwrap_or(Value::Null);
            json!({"group_id": status["group_id"], "group": status["group"], "enabled": status["enabled"],
                   "usable": status["usable"], "unusable_reason": status["unusable_reason"], "id": p.id, "name": p.name, "provider": provider_of(&p.harness), "harness_family": p.harness, "harnesses": harnesses,
                   "kind": if p.is_system { "follows-app" } else { "fixed" }, "follows": follows(&p), "last_used_ms": used, "active_runs": active,
                   "removable": true, "account": p.account})
        }).collect();
        let groups = crate::account_groups::listing(&store.conn)?;
        let removed = crate::account_forget::removed_sign_ins(&store.conn)?;
        Ok(json!({"accounts": list, "providers": providers_with_removed(&removed), "groups": groups}))
    }

    /// Adds an account into a group (AC-309): the one it was added from, else Personal.
    pub fn account_create_in(&self, provider: &str, name: &str, group_id: Option<&str>) -> Result<Value> {
        let harness = harness_for(provider).ok_or_else(|| anyhow!("{provider} has no account login Overseer can use (no API keys)"))?;
        // A short label, its name everywhere (AC-309): no account is added without one.
        if name.trim().is_empty() || name.trim().chars().count() > 40 {
            bail!("an account needs a short label (1 to 40 characters)");
        }
        let group_id = self.group_for_new_account(group_id)?;
        let profile = self.create_profile(name, harness)?;
        let group = crate::account_groups::move_account(&self.store.lock().unwrap().conn, &profile.id, &group_id)?;
        Ok(json!({"account": profile, "provider": provider, "group_id": group.id, "group": group.name}))
    }

    /// Adds this computer's own sign-in back after the owner removed it.
    pub fn account_restore_sign_in(&self, provider: &str, group_id: Option<&str>) -> Result<Value> {
        let harness = harness_for(provider).ok_or_else(|| anyhow!("{provider} has no account login Overseer can use (no API keys)"))?;
        let group_id = self.group_for_new_account(group_id)?;
        let profile = {
            let store = self.store.lock().unwrap();
            if !crate::account_forget::sign_in_removed(&store.conn, harness)? {
                bail!("This computer's {} sign-in is already in Accounts", provider_words(harness));
            }
            let profile = system_profile(harness);
            store.insert_profile(&profile)?;
            crate::account_forget::restore_sign_in(&store.conn, harness)?;
            profile
        };
        let group = crate::account_groups::move_account(&self.store.lock().unwrap().conn, &profile.id, &group_id)?;
        self.emit(None, None, "profile", "daemon", "exact", json!({"profile": profile}))?;
        Ok(json!({"account": profile, "provider": provider, "group_id": group.id, "group": group.name}))
    }

    fn group_for_new_account(&self, group_id: Option<&str>) -> Result<String> {
        let group_id = group_id.filter(|g| !g.is_empty()).unwrap_or(crate::account_groups::PERSONAL);
        if !crate::account_groups::groups(&self.store.lock().unwrap().conn)?.iter().any(|g| g.id == group_id) {
            bail!("no account group {group_id}");
        }
        Ok(group_id.to_string())
    }

    /// Removes an account and everything Overseer stored about it. An added account's own
    /// credential folder goes too; this computer's own sign-in is never touched.
    pub fn account_remove(self: &std::sync::Arc<Self>, id: &str) -> Result<Value> {
        let profile = self.profile(id)?;
        let busy = self.store.lock().unwrap().runs()?.into_iter().any(|r| r.profile_id.as_deref() == Some(id) && ACTIVE.contains(&r.status.as_str()));
        if busy {
            bail!("{} has active runs; stop them before removing the account", profile.name);
        }
        let codex_home = Self::profile_env(&profile).get("CODEX_HOME").cloned();
        if !profile.is_system {
            self.remove_account_folder(&profile)?;
        }
        self.forget_account(&profile, codex_home.as_deref())?;
        self.emit(None, None, "profile", "user", "exact", json!({"profile_id": id, "action": "removed", "at": now()}))?;
        Ok(json!({"removed": id}))
    }

    /// An added account's sign-in lives in its own folder under Overseer's profiles: it is deleted.
    fn remove_account_folder(&self, profile: &Profile) -> Result<()> {
        let home = profile.home.clone().ok_or_else(|| anyhow!("account has no folder"))?;
        let home = std::path::PathBuf::from(home);
        let root = std::fs::canonicalize(paths::profiles_dir())?;
        let canon = std::fs::canonicalize(&home).unwrap_or(home.clone());
        if !canon.starts_with(&root) || canon == root {
            bail!("refusing to remove a folder outside Overseer's profiles directory");
        }
        if let Some(account) = Self::antigravity_home(profile) {
            account.sign_out()?;
        }
        std::fs::remove_dir_all(&canon)?;
        Ok(())
    }

    /// Everything Overseer keeps about the account: the store, the learning file, the limit log,
    /// its Codex servers' folders, its automatic-use setting and what the daemon remembers of its
    /// last reads.
    fn forget_account(self: &std::sync::Arc<Self>, profile: &Profile, codex_home: Option<&str>) -> Result<()> {
        let (words, pools) = {
            let store = self.store.lock().unwrap();
            let words = crate::account_forget::erasable_words(&store.conn, profile)?;
            let pools = crate::account_forget::pools(&store.conn, &profile.id)?;
            crate::account_forget::erasing(&store.conn, || crate::client_preferences::remove_account(&store, &profile.id))?;
            crate::account_forget::forget_learned(&store, &profile.id)?;
            (words, pools)
        };
        crate::limit_capture::forget_account(&pools, &words);
        if profile.harness == "codex" {
            crate::codex_host::forget_home(codex_home);
        }
        self.forget_account_reads(&profile.id);
        crate::continuity::forget_account(self, &profile.id)?;
        Ok(())
    }
}

/// This computer's own sign-in for one tool, as the daemon first adds it.
pub fn system_profile(harness: &str) -> Profile {
    Profile {
        id: format!("system-{harness}"),
        name: provider_words(harness).into(),
        harness: harness.into(),
        home: None,
        is_system: true,
        created_ms: now(),
        account: None,
    }
}

/// The providers, each saying whether its sign-in on this computer was removed and can be added back.
fn providers_with_removed(removed: &[String]) -> Value {
    let mut all = providers();
    for provider in all.as_array_mut().into_iter().flatten() {
        let harness = provider["id"].as_str().and_then(harness_for);
        provider["computer_sign_in_removed"] = json!(harness.is_some_and(|h| removed.iter().any(|r| r == h)));
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(name: &str, harness: &str, system: bool) -> Profile {
        Profile { id: "p".into(), name: name.into(), harness: harness.into(), home: None, is_system: system, created_ms: 0, account: None }
    }

    #[test]
    fn an_email_keeps_three_letters_of_its_local_part_and_its_domain() {
        assert_eq!(short_email("samira@work.example").as_deref(), Some("sam…@work.example"));
        assert_eq!(short_email(" Ana@Work.Example ").as_deref(), Some("Ana@work.example"));
        assert_eq!(short_email("bob@x.io").as_deref(), Some("bob@x.io"));
        assert_eq!(short_email("émilie@exemple.fr").as_deref(), Some("émi…@exemple.fr"));
        for bad in ["", "no-at-sign", "@work.example", "samira@", "samira@localhost", "a b@c.com"] {
            assert_eq!(short_email(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn a_gemini_account_is_read_from_its_own_folder_without_its_credentials() {
        let account = tempfile::tempdir().unwrap();
        let home = tempfile::TempDir::new_in(account.path()).unwrap();
        let g = home.path().join(".gemini");
        std::fs::create_dir_all(&g).unwrap();
        assert_eq!(gemini_sign_in(home.path())["logged_in"], false);
        std::fs::write(g.join("settings.json"), r#"{"security":{"auth":{"selectedType":"oauth-personal"}}}"#).unwrap();
        assert_eq!(gemini_sign_in(home.path())["logged_in"], false, "chosen but not finished");
        std::fs::write(g.join("oauth_creds.json"), "SECRET").unwrap();
        std::fs::write(g.join("google_accounts.json"), r#"{"active":"ana@work.example","old":[]}"#).unwrap();
        let seen = gemini_sign_in(home.path());
        assert_eq!((seen["logged_in"].clone(), seen["email"].as_str()), (json!(true), Some("ana@work.example")));
        assert!(!seen.to_string().contains("SECRET"));
        std::fs::write(g.join("settings.json"), r#"{"security":{"auth":{"selectedType":"gemini-api-key"}}}"#).unwrap();
        let key = gemini_sign_in(home.path());
        assert_eq!(key["logged_in"], false);
        assert!(key["detail"].as_str().unwrap().contains("API key"));
        std::fs::write(g.join("settings.json"), r#"{"security":{"auth":{"selectedType":"vertex-ai"}}}"#).unwrap();
        assert_eq!(gemini_sign_in(home.path())["logged_in"], false, "no application default credentials yet");
        std::fs::create_dir_all(account.path().join("gcloud")).unwrap();
        std::fs::write(account.path().join("gcloud/application_default_credentials.json"), "{}").unwrap();
        assert_eq!(gemini_sign_in(home.path())["logged_in"], true);
        assert!(gemini_sign_out(home.path()).unwrap());
        assert!(!g.join("oauth_creds.json").exists() && g.join("settings.json").exists());
        assert!(!gemini_sign_out(home.path()).unwrap());
        assert_eq!(provider_of("gemini"), "google");
        assert_eq!(harness_for("google"), Some("gemini"));
        assert_eq!(shown(&profile("Work Gemini", "gemini", false), Some("ana…@work.example"), None)["label"], "Gemini · ana…@work.example · Work Gemini");
    }

    /// Claude Code 2.1.311's own account record (fixtures/claude-config): an Ultra account whose
    /// auth status says "max" is named by its `planDisplayName`.
    #[test]
    fn claude_names_the_plan_from_its_own_account_record() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(".claude.json");
        let recorded = include_str!("../../fixtures/claude-config/oauth-account-2.1.311.json");
        std::fs::write(&file, recorded).unwrap();
        assert_eq!(claude_plan_display(&file).as_deref(), Some("Ultra"));
        assert_eq!(plan_words("Ultra").as_deref(), Some("Ultra"));
        // No record, no field, or not a plain name: unknown, so the caller uses subscriptionType.
        assert_eq!(claude_plan_display(&dir.path().join("missing.json")), None);
        let mut record: Value = serde_json::from_str(recorded).unwrap();
        record["oauthAccount"].as_object_mut().unwrap().remove("planDisplayName");
        std::fs::write(&file, record.to_string()).unwrap();
        assert_eq!(claude_plan_display(&file), None);
        for odd in [json!(""), json!("Ultra\u{202e}"), json!(42), json!("x".repeat(41))] {
            record["oauthAccount"]["planDisplayName"] = odd.clone();
            std::fs::write(&file, record.to_string()).unwrap();
            assert_eq!(claude_plan_display(&file), None, "{odd}");
        }
        // Where the record is: the account's own folder, or the home folder for this computer's sign-in.
        let env = |pairs: &[(&str, &str)]| pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect::<std::collections::BTreeMap<_, _>>();
        assert_eq!(claude_json_path(&env(&[("CLAUDE_CONFIG_DIR", "/a/claude"), ("HOME", "/h")])), Some(std::path::PathBuf::from("/a/claude/.claude.json")));
        assert_eq!(claude_json_path(&env(&[("HOME", "/h")])), Some(std::path::PathBuf::from("/h/.claude.json")));
    }

    #[test]
    fn a_plan_reads_as_words() {
        assert_eq!(plan_words("max").as_deref(), Some("Max"));
        assert_eq!(plan_words("pro_lite").as_deref(), Some("Pro Lite"));
        assert_eq!(plan_words("TEAM").as_deref(), Some("Team"));
        assert_eq!(plan_words("").as_deref(), None);
    }

    #[test]
    fn every_account_names_its_provider_plan_email_and_whose_login_it_is() {
        // This computer's sign-in carries its own label, its account's email by default.
        let mac = shown(&profile("sam…@work.example", "claude", true), Some("sam…@work.example"), Some("max"));
        assert_eq!(mac["label"], "Claude Max · sam…@work.example");
        assert_eq!(mac["name"], "sam…@work.example");
        assert_eq!(mac["tip"], "This computer's sign-in");
        assert_eq!(mac["short"], "Claude Max · sam…@work.example");
        assert_eq!(mac["default"], true);
        // Renamed by the owner: its label, with its plan and email beside it.
        let renamed = shown(&profile("Personal", "claude", true), Some("sam…@work.example"), Some("max"));
        assert_eq!((renamed["name"].as_str(), renamed["plan"].as_str(), renamed["email"].as_str()), (Some("Personal"), Some("Max"), Some("sam…@work.example")));
        let work = shown(&profile("Work ChatGPT", "codex", false), Some("wor…@acme.example"), Some("team"));
        assert_eq!(work["label"], "ChatGPT Team · wor…@acme.example · Work ChatGPT");
        let agy = shown(&profile("main", "antigravity", false), None, Some("Antigravity Starter Quota"));
        assert_eq!((agy["label"].as_str(), agy["short"].as_str()), (Some("Antigravity Starter Quota · main"), Some("Antigravity Starter Quota · main")));
        // Not signed in yet: its first label, the provider's name, said once.
        let unread = shown(&profile("ChatGPT", "codex", true), None, None);
        assert_eq!(unread["label"], "ChatGPT");
        assert_eq!(unread["short"], "ChatGPT");
        for v in [&mac, &work, &unread] {
            let text = v.to_string();
            assert!(!text.contains("Your login") && !text.contains("existing login") && !text.contains("default login") && !text.contains("claude") && !text.contains("codex"), "{text}");
        }
    }
}
