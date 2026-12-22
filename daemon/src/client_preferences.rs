//! Cross-client presentation preferences in the existing authoritative database.
//! These contain identifiers only: never credentials, account booking or Auto allowlists.
use anyhow::{bail, Result};
use rusqlite::OptionalExtension;
use serde_json::{json, Value};
use crate::{daemon::Daemon, store::{Profile, Store}};

const KEY: &str = "client.presentation.v1";
const HOST_KEY: &str = "client.editor_scheme.v1";
const PRIMARY_HARNESSES: &[&str] = &["claude", "codex", "opencode", crate::opencode_bridge::HARNESS];
pub const HOST_SCHEMES: &[&str] = &["vscode", "vscode-insiders", "vscodium", "vscode-oss", "code-oss", "overseer-dev-app", "overseer-desktop"];
/// The Overseer app's own scheme: the default link target (VS Code is retired, AGENTS.md "Standalone only").
pub const APP_SCHEME: &str = "overseer-desktop";

/// Overseer Dev's scheme: what a dev daemon's links open (scripts/dev, `just dev`).
pub const DEV_APP_SCHEME: &str = "overseer-dev-app";

/// Which Overseer a daemon is, for its links: production (the standard data folder), a dev daemon
/// (`OVERSEER_INSTANCE`), or any other (tests with their own data folder).
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum LinkOwner { Production, Dev, Other }

pub fn link_owner() -> LinkOwner {
    if crate::paths::instance().is_some() { LinkOwner::Dev }
    else if crate::paths::data_dir() == crate::paths::standard_data_dir() { LinkOwner::Production }
    else { LinkOwner::Other }
}

/// The scheme links use for a host scheme. A dev daemon's links (its notifications, its menu-bar
/// item) always open Overseer Dev, and production's never do: production's open the installed
/// Overseer app. Elsewhere VS Code's own schemes (a host or a saved preference from before VS Code
/// was retired) open the Overseer app instead, and every other recognized scheme is kept.
fn link_scheme(scheme: &str) -> String {
    match (link_owner(), own_dev_scheme()) {
        (LinkOwner::Dev, Some(own)) => own,
        (owner, _) => link_scheme_for(scheme, owner),
    }
}

/// A dev daemon's own Overseer Dev (`just dev`): every checkout's app is its own copy whose URL
/// scheme is `overseer-dev-app-NAME` (scripts/dev-app-instance.js), so a dev daemon's links
/// open its own pair's app and never another checkout's.
pub fn dev_app_scheme_for(instance: &str) -> Option<String> {
    let name = instance.strip_prefix("dev-")?;
    let valid = !name.is_empty() && name.len() <= 32 && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    valid.then(|| format!("{DEV_APP_SCHEME}-{name}"))
}
fn own_dev_scheme() -> Option<String> { crate::paths::instance().and_then(|i| dev_app_scheme_for(&i)) }
fn known_scheme(scheme: &str) -> bool { HOST_SCHEMES.contains(&scheme) || own_dev_scheme().as_deref() == Some(scheme) }

pub fn link_scheme_for(scheme: &str, owner: LinkOwner) -> String {
    match owner {
        LinkOwner::Dev => DEV_APP_SCHEME.into(),
        LinkOwner::Production if scheme == DEV_APP_SCHEME => APP_SCHEME.into(),
        _ if matches!(scheme, "vscode" | "vscode-insiders") => APP_SCHEME.into(),
        _ => scheme.into(),
    }
}

static HOST_ORDER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
fn host_order() -> u64 { HOST_ORDER.fetch_add(1, std::sync::atomic::Ordering::Relaxed) }
pub struct UiHost { scheme: String, focused: bool, focus_order: u64, connected_order: u64 }

pub fn register_host(d: &Daemon, id: u64) {
    d.ui_hosts.lock().unwrap().entry(id).or_insert(UiHost { scheme: APP_SCHEME.into(), focused: false, focus_order: 0, connected_order: host_order() });
}
pub fn desktop_host(d: &Daemon) -> Option<u64> {
    let hosts = d.ui_hosts.lock().unwrap();
    let supported = hosts.iter().filter(|(id, _)| d.desktop_open.supports(**id));
    supported.max_by_key(|(id, h)| (h.focused, h.focus_order, h.connected_order, **id)).map(|(id, _)| *id)
}
fn live_scheme(d: &Daemon) -> Option<String> {
    d.ui_hosts.lock().unwrap().iter().max_by_key(|(id, h)| (h.focused, h.focus_order, h.connected_order, **id)).map(|(_, h)| h.scheme.clone())
}
fn persist_host(d: &Daemon) -> Result<()> {
    if let Some(scheme) = live_scheme(d) {
        let store = d.store.lock().unwrap();
        store.conn.execute("INSERT INTO meta(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value<>excluded.value", rusqlite::params![HOST_KEY, scheme])?;
    }
    Ok(())
}
pub fn update_host(d: &Daemon, id: u64, focused: bool, scheme: Option<&str>) -> Result<()> {
    if scheme.is_some_and(|s| !known_scheme(s)) { bail!("Unknown editor URI scheme."); }
    {
        let mut hosts = d.ui_hosts.lock().unwrap();
        let host = hosts.get_mut(&id).ok_or_else(|| anyhow::anyhow!("Only a recognized local editor connection can report its host."))?;
        if let Some(scheme) = scheme { host.scheme = scheme.into(); }
        host.focused = focused;
        if focused { host.focus_order = host_order(); }
    }
    persist_host(d)
}
pub fn remove_host(d: &Daemon, id: u64) { d.ui_hosts.lock().unwrap().remove(&id); let _ = persist_host(d); }
pub fn host_scheme(d: &Daemon) -> String {
    let scheme = live_scheme(d).unwrap_or_else(|| {
        let stored: Option<String> = d.store.lock().unwrap().conn.query_row("SELECT value FROM meta WHERE key=?1", [HOST_KEY], |r| r.get(0)).optional().ok().flatten();
        stored.filter(|s| known_scheme(s)).unwrap_or_else(|| APP_SCHEME.into())
    });
    link_scheme(&scheme)
}

pub fn read(store: &Store) -> Result<Value> {
    let raw: Option<String> = store.conn.query_row("SELECT value FROM meta WHERE key=?1", [KEY], |r| r.get(0)).optional()?;
    let Some(raw) = raw else { return Ok(json!({"pins": []})); };
    let mut value = match serde_json::from_str::<Value>(&raw) {
        Ok(value) if value.is_object() => value,
        _ => json!({"pins": []}),
    };
    // A chat default this build cannot use (an older Overseer saved one naming an Agent-only
    // harness) is no choice: the chat uses its default. Nothing is rewritten.
    if !value["manual"].is_null() && !PRIMARY_HARNESSES.contains(&value["manual"]["harness"].as_str().unwrap_or("")) {
        value["manual"] = Value::Null;
    }
    for field in ["manual", "agent_manual"] {
        if let Some(id) = value[field]["account"].as_str() {
            let exists: bool = store.conn.query_row("SELECT EXISTS(SELECT 1 FROM profiles WHERE id=?1)", [id], |r| r.get(0))?;
            if !exists { value[field] = Value::Null; }
        }
    }
    // State refreshes are frequent. Check only pinned identifiers, never parse every run/task a
    // second time or read account homes just to display a preference.
    let mut query = store.conn.prepare("SELECT 1 FROM runs r JOIN tasks t ON t.id=r.task_id WHERE r.id=?1 AND t.archived_ms IS NULL LIMIT 1")?;
    let mut pins = Vec::new();
    for id in value["pins"].as_array().into_iter().flatten().filter_map(Value::as_str).take(1000) {
        if query.query_row([id], |r| r.get::<_, i64>(0)).optional()?.is_some() { pins.push(id.to_string()); }
    }
    value["pins"] = json!(pins);
    Ok(value)
}

fn compatible(profile: &Profile, harness: &str) -> bool {
    profile.harness == harness || (profile.harness == "codex" && harness == "codex-app")
        || (profile.harness == "opencode" && harness == "opencode-serve")
}

/// The harness name an effort choice is kept under: the chat's own name for it (Codex's app
/// server is "codex", OpenCode's server "opencode").
pub fn effort_harness(harness: &str) -> &str {
    match harness { "codex-app" => "codex", "opencode-serve" => "opencode", other => other }
}

/// The key of Overseer's effort choice for one harness and model: "<harness>/<model>", the model
/// empty for the account's default model.
pub fn effort_key(harness: &str, model: Option<&str>) -> String {
    format!("{}/{}", effort_harness(harness), model.unwrap_or(""))
}

/// Overseer's reasoning effort per harness and model (`manual.efforts`): identifiers only. Which
/// efforts a model offers is its harness's own list, checked when a turn starts, so an effort it
/// no longer offers is its default, never an error.
fn checked_efforts(value: &Value) -> Result<serde_json::Map<String, Value>> {
    let map = value.as_object().ok_or_else(|| anyhow::anyhow!("Efforts must be an object."))?;
    if map.len() > 64 { bail!("Too many effort choices."); }
    for (key, effort) in map {
        let (harness, model) = key.split_once('/').ok_or_else(|| anyhow::anyhow!("Invalid effort choice."))?;
        if !PRIMARY_HARNESSES.contains(&harness) || model.len() > 300 || model.chars().any(char::is_control) {
            bail!("Invalid effort choice.");
        }
        let effort = effort.as_str().ok_or_else(|| anyhow::anyhow!("Invalid effort choice."))?;
        crate::adapters::validate_effort(harness, Some(effort))?;
    }
    Ok(map.clone())
}

fn write_preferences(store: &Store, params: &Value) -> Result<Value> {
    let fields = params
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("Preferences must be an object."))?;
    if fields.is_empty()
        || fields
            .keys()
            .any(|k| k != "manual" && k != "agent_manual" && k != "pin" && k != "confirm_pending_transfer")
    {
        bail!("Unknown client preference.");
    }
    let mut value = read(store)?;
    let previous = value["manual"].clone();
    for field in ["manual", "agent_manual"] {
        if let Some(manual) = params.get(field) {
            if manual.is_null() {
                value[field] = Value::Null;
            } else {
                let id = manual["account"]
                    .as_str()
                    .ok_or_else(|| anyhow::anyhow!("Choose an explicit account."))?;
                let harness = manual["harness"].as_str().unwrap_or("");
                let model = manual["model"].as_str().unwrap_or("");
                if field == "manual" && !PRIMARY_HARNESSES.contains(&harness) {
                    bail!("Choose a supported primary chat harness.");
                }
                if model.len() > 300 || model.chars().any(char::is_control) {
                    bail!("Invalid model name.");
                }
                let profile = store
                    .profiles()?
                    .into_iter()
                    .find(|p| p.id == id)
                    .ok_or_else(|| anyhow::anyhow!("That account is no longer available."))?;
                if !compatible(&profile, harness) {
                    bail!("That account does not support this harness.");
                }
                let mut chosen = json!({"account": id, "harness": harness, "model": model});
                if field == "manual" {
                    if let Some(efforts) = manual.get("efforts").filter(|v| !v.is_null()) {
                        let efforts = checked_efforts(efforts)?;
                        if !efforts.is_empty() { chosen["efforts"] = Value::Object(efforts); }
                    }
                }
                value[field] = chosen;
            }
        }
    }
    if params.get("manual").is_some() {
        crate::overseer::message_queue::check_transfer(
            store,
            &previous,
            &value["manual"],
            params["confirm_pending_transfer"].as_str(),
        )?;
    }
    if let Some(pin) = params.get("pin") {
        let id = pin["run_id"]
            .as_str()
            .ok_or_else(|| anyhow::anyhow!("Missing agent identity."))?;
        let on = pin["on"]
            .as_bool()
            .ok_or_else(|| anyhow::anyhow!("Missing pin choice."))?;
        let run = store
            .runs()?
            .into_iter()
            .find(|r| r.id == id)
            .ok_or_else(|| anyhow::anyhow!("That agent is no longer available."))?;
        if on
            && !store
                .tasks()?
                .iter()
                .any(|t| t.id == run.task_id && t.archived_ms.is_none())
        {
            bail!("Archived agents cannot be pinned.");
        }
        let mut pins: Vec<String> = value["pins"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|p| *p != id)
            .map(str::to_string)
            .collect();
        if on {
            if pins.len() >= 1000 {
                bail!("Too many pinned agents.");
            }
            pins.push(id.to_string());
        }
        value["pins"] = json!(pins);
    }
    store.conn.execute("INSERT INTO meta(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", rusqlite::params![KEY, value.to_string()])?;
    Ok(value)
}

pub fn set(d: &Daemon, params: &Value) -> Result<Value> {
    if !matches!(crate::server::native_authority(), Some(crate::server::NativeAuthority::LocalOwner)) { bail!("Only the local owner can change client preferences."); }
    let guard = crate::overseer::session::TURN_START.lock().unwrap_or_else(|e| e.into_inner());
    // Choosing Local must work before the first task has created a private profile.
    for key in ["manual", "agent_manual"] {
        let manual = &params[key];
        if manual["harness"] != crate::opencode_bridge::HARNESS {
            if manual["account"] == crate::opencode_bridge::LOCAL_PROFILE {
                bail!("Use the local model connection for this profile.");
            }
            continue;
        }
        if manual["account"] != crate::opencode_bridge::LOCAL_PROFILE {
            bail!("Local models use Overseer's isolated profile.");
        }
        let model = manual["model"].as_str().unwrap_or_default();
        if !model.is_empty() && !model.starts_with("ollama/") && !model.starts_with("mlx/") {
            bail!("Select an installed local model.");
        }
        crate::opencode_bridge::local_profile(d)?;
    }
    let value = { let store = d.store.lock().unwrap(); write_preferences(&store, params)? };
    if let Some(manual) = params.get("manual").filter(|v| !v.is_null()) {
        let session = d.overseer_session()?;
        if let Some(run) = session["run_id"].as_str().and_then(|id| d.run(id).ok()).map(|run| d.overseer_route_origin(run)) {
            let harness = manual["harness"].as_str().map(crate::adapters::canonical_harness);
            if run.profile_id.as_deref() != manual["account"].as_str() || Some(run.harness.as_str()) != harness {
                // Existing history stays archived with its original account; a default change
                // cannot silently send the next owner turn through that previous session.
                d.overseer_route_changed(&guard)?;
            } else {
                // Keep this conversation/context; the next turn can explicitly
                // return to the harness default without inheriting run.model.
                d.store.lock().unwrap().conn.execute("UPDATE overseer_sessions SET model=?2 WHERE id=?1", rusqlite::params![session["id"].as_str(), manual["model"].as_str().filter(|m| !m.is_empty())])?;
            }
        }
    }
    d.emit(None, None, "client_preferences", "user", "exact", json!({"changed": true}))?;
    Ok(value)
}

/// Called with the authoritative Store mutex held: selection and deletion commit together.
/// Eligibility is compatible profile + current checked policy, not a live-auth claim.
pub fn remove_account(store: &Store, id: &str) -> Result<()> {
    let transaction = store.conn.unchecked_transaction()?;
    let mut value = read(store)?;
    for field in ["manual", "agent_manual"] {
    if value[field]["account"].as_str() == Some(id) {
        let harness = value[field]["harness"].as_str().unwrap_or("").to_string();
        let settings = crate::continuity::load_settings_with_conn(&store.conn);
        let mut candidates: Vec<_> = store.profiles()?.into_iter().filter(|profile|
            profile.id != id && profile.id != crate::continuity::LOCAL_CODEX_PROFILE
            && profile.id != crate::opencode_bridge::LOCAL_PROFILE
            && compatible(profile, &harness) && settings.allows_profile(&profile.id)).collect();
        candidates.sort_by(|a, b| (!a.is_system, a.created_ms, &a.id).cmp(&(!b.is_system, b.created_ms, &b.id)));
        // Effort choices are per harness and model, not per account: they stay.
        // Removing an account must not move a waiting message to a replacement login.
        if field == "manual" && crate::overseer::message_queue::has_pending(store)? {
            candidates.clear();
        }
        let efforts = value[field].get("efforts").cloned();
        value[field] = candidates.first().map(|profile| {
            let mut chosen = json!({"account":profile.id,"harness":harness,"model":""});
            if let Some(efforts) = efforts { chosen["efforts"] = efforts; }
            chosen
        }).unwrap_or(Value::Null);
        store.conn.execute("INSERT INTO meta(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", rusqlite::params![KEY, value.to_string()])?;
    }
    }
    crate::account_forget::forget_stored(store, id)?;
    store.delete_profile(id)?;
    transaction.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_dev_daemons_links_open_overseer_dev_and_productions_never_do() {
        for scheme in HOST_SCHEMES {
            assert_eq!(link_scheme_for(scheme, LinkOwner::Dev), "overseer-dev-app", "dev, host {scheme}");
            assert_ne!(link_scheme_for(scheme, LinkOwner::Production), "overseer-dev-app", "production, host {scheme}");
        }
        assert_eq!(link_scheme_for("overseer-dev-app", LinkOwner::Production), "overseer-desktop");
        assert_eq!(link_scheme_for("overseer-desktop", LinkOwner::Production), "overseer-desktop");
        assert_eq!(link_scheme_for("vscode", LinkOwner::Production), "overseer-desktop");
        // A test daemon keeps the host's own Overseer app scheme (scenario-notify-agents).
        assert_eq!(link_scheme_for("overseer-dev-app", LinkOwner::Other), "overseer-dev-app");
        assert_eq!(link_scheme_for("vscode-insiders", LinkOwner::Other), "overseer-desktop");
    }
    #[test]
    fn each_dev_daemon_has_its_own_app_scheme() {
        assert_eq!(dev_app_scheme_for("dev-live").as_deref(), Some("overseer-dev-app-live"));
        assert_eq!(dev_app_scheme_for("dev-account-groups").as_deref(), Some("overseer-dev-app-account-groups"));
        for bad in ["production", "dev-", "dev-A", "dev-a b", "live"] { assert_eq!(dev_app_scheme_for(bad), None, "{bad}"); }
    }
    fn profile(store: &Store, id: &str, harness: &str, system: bool, created: i64) {
        store.insert_profile(&Profile { id: id.into(), name: id.into(), harness: harness.into(),
            home: None, is_system: system, created_ms: created, account: None }).unwrap();
    }
    fn choose(store: &Store, value: Value) {
        store.conn.execute("INSERT INTO meta(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            rusqlite::params![KEY, json!({"pins":[],"manual":value}).to_string()]).unwrap();
    }
    fn exclude(store: &Store, ids: &[&str]) {
        store.conn.execute("INSERT INTO meta(key,value) VALUES('continuity.settings',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            [json!({"excludedProfiles":ids}).to_string()]).unwrap();
    }
    fn fixture() -> Store {
        let store = Store::open(std::path::Path::new(":memory:")).unwrap();
        profile(&store,"removed","codex",false,1);
        profile(&store,"b-first","codex",false,2);
        profile(&store,"a-first","codex",false,2);
        profile(&store,"system-codex","codex",true,9);
        profile(&store,"system-claude","claude",true,0);
        profile(&store,crate::continuity::LOCAL_CODEX_PROFILE,"codex",false,0);
        choose(&store,json!({"account":"removed","harness":"codex","model":"account-specific-model"}));
        store
    }
    #[test]
    fn removed_manual_account_prefers_checked_same_harness_system_default_and_clears_model() {
        let store=fixture(); remove_account(&store,"removed").unwrap();
        assert_eq!(read(&store).unwrap()["manual"],json!({"account":"system-codex","harness":"codex","model":""}));
        assert!(store.profile("removed").unwrap().is_none());
    }
    #[test]
    fn removed_manual_account_uses_stable_checked_fallback_or_explicit_null_without_cross_harness() {
        for (excluded, expected) in [
            (vec!["system-codex"],Some("a-first")),
            (vec!["system-codex","a-first"],Some("b-first")),
            (vec!["system-codex","a-first","b-first"],None),
        ] {
            let store=fixture();exclude(&store,&excluded);let settings=crate::continuity::load_settings_with_conn(&store.conn);
            remove_account(&store,"removed").unwrap();let value=read(&store).unwrap();
            assert_eq!(value["manual"]["account"].as_str(),expected);
            if expected.is_none(){assert!(value["manual"].is_null(),"neither another harness nor an internal local-model profile is an account fallback");}
            assert_eq!(crate::continuity::load_settings_with_conn(&store.conn),settings);
        }
    }
    #[test]
    fn account_removal_preserves_explicit_null_and_concurrent_other_choice() {
        let store=fixture();choose(&store,Value::Null);remove_account(&store,"removed").unwrap();assert!(read(&store).unwrap()["manual"].is_null());
        let store=std::sync::Arc::new(std::sync::Mutex::new(fixture()));
        let ready=std::sync::Arc::new(std::sync::Barrier::new(2));
        let other=json!({"account":"system-claude","harness":"claude","model":"keep-model"});
        std::thread::scope(|scope| {
            let worker_store=store.clone();let worker_ready=ready.clone();
            scope.spawn(move||{worker_ready.wait();remove_account(&worker_store.lock().unwrap(),"removed").unwrap();});
            ready.wait();choose(&store.lock().unwrap(),other.clone());
        });
        assert_eq!(read(&store.lock().unwrap()).unwrap()["manual"],other,"a newer explicit choice wins in either Store-lock ordering");
    }
    #[test]
    fn account_removal_rolls_back_default_change_if_profile_deletion_fails() {
        let store=fixture();let before=read(&store).unwrap();
        store.conn.execute_batch("CREATE TRIGGER fixture_refuse_delete BEFORE DELETE ON profiles WHEN OLD.id='removed' BEGIN SELECT RAISE(ABORT,'fixture delete failure'); END;").unwrap();
        assert!(remove_account(&store,"removed").is_err());assert_eq!(read(&store).unwrap(),before);assert!(store.profile("removed").unwrap().is_some());
    }
    #[test]
    fn account_removal_never_retargets_existing_runs_or_frozen_account_selection() {
        let store=fixture();
        store.conn.execute_batch("INSERT INTO workspaces(id,path,repo_root,common_dir,kind,created_ms) VALUES('w','/fixture','/fixture','/fixture/.git','worktree',1);
            INSERT INTO tasks(id,title,prompt,repo_root,workspace_id,created_ms) VALUES('t','Keep task','Keep prompt','/fixture','w',1);
            INSERT INTO runs(id,task_id,harness,profile_id,model,workspace_id,status,created_ms,title) VALUES('r','t','codex','removed','original-model','w','completed',1,'Keep run');").unwrap();
        let tx=store.conn.unchecked_transaction().unwrap();
        crate::account_selection::freeze_manual_dispatch(&store.conn,"t","r",&std::collections::BTreeSet::from(["removed".into()]),&json!([])).unwrap();tx.commit().unwrap();
        let frozen: String=store.conn.query_row("SELECT profiles FROM auto_account_selections WHERE task_id='t'",[],|row|row.get(0)).unwrap();
        let run: (String,String,String)=store.conn.query_row("SELECT profile_id,model,status FROM runs WHERE id='r'",[],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?))).unwrap();
        remove_account(&store,"removed").unwrap();
        assert_eq!(store.conn.query_row("SELECT profiles FROM auto_account_selections WHERE task_id='t'",[],|row|row.get::<_,String>(0)).unwrap(),frozen);
        assert_eq!(store.conn.query_row("SELECT profile_id,model,status FROM runs WHERE id='r'",[],|row|Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,String>(2)?))).unwrap(),run);
    }
    #[test]
    fn direct_agent_choice_is_shared_without_changing_primary_or_routing_policy() {
        let store=fixture();let before=read(&store).unwrap();let policy=crate::continuity::load_settings_with_conn(&store.conn);
        let agent=json!({"account":"b-first","harness":"codex-app","model":"app-model"});
        let value=write_preferences(&store,&json!({"agent_manual":agent})).unwrap();
        assert_eq!(value["manual"],before["manual"]);assert_eq!(value["agent_manual"],agent);
        assert_eq!(read(&store).unwrap()["agent_manual"],agent);
        assert_eq!(crate::continuity::load_settings_with_conn(&store.conn),policy);
        let primary=json!({"account":"system-claude","harness":"claude","model":"primary-model"});
        let value=write_preferences(&store,&json!({"manual":primary})).unwrap();
        assert_eq!(value["manual"],primary);assert_eq!(value["agent_manual"],agent);
    }
    #[test]
    fn primary_rejects_direct_only_harness_and_invalid_mixed_updates_commit_nothing() {
        let store=fixture();let before=read(&store).unwrap();
        assert!(write_preferences(&store,&json!({"manual":{"account":"removed","harness":"codex-app","model":""}})).is_err());
        assert_eq!(read(&store).unwrap(),before);
        assert!(write_preferences(&store,&json!({"manual":{"account":"system-claude","harness":"claude","model":""},"agent_manual":{"account":"missing","harness":"codex","model":""}})).is_err());
        assert_eq!(read(&store).unwrap(),before);
    }
    #[test]
    fn a_saved_chat_default_naming_an_agent_only_harness_falls_back_to_the_default() {
        // An older Overseer could save the chat default as an Agent-only harness (codex-app).
        let store=fixture();let old=json!({"account":"system-codex","harness":"codex-app","model":"app-model"});choose(&store,old);
        let raw:String=store.conn.query_row("SELECT value FROM meta WHERE key=?1",[KEY],|r|r.get(0)).unwrap();
        let value=read(&store).unwrap();assert!(value["manual"].is_null(),"the chat uses its default");assert!(value["agent_manual"].is_null(),"nothing is moved");
        assert_eq!(store.conn.query_row("SELECT value FROM meta WHERE key=?1",[KEY],|r|r.get::<_,String>(0)).unwrap(),raw,"reading does not rewrite stored data");
        let explicit=json!({"account":"b-first","harness":"codex","model":"keep-agent-model"});
        let mut both=read(&store).unwrap();both["agent_manual"]=explicit.clone();both["manual"]=json!({"account":"system-codex","harness":"codex-app","model":"old"});
        store.conn.execute("UPDATE meta SET value=?1 WHERE key=?2",rusqlite::params![both.to_string(),KEY]).unwrap();
        assert_eq!(read(&store).unwrap()["agent_manual"],explicit);assert!(read(&store).unwrap()["manual"].is_null());
    }
    #[test]
    fn removing_agent_default_preserves_primary_and_does_not_broaden_policy() {
        let store=fixture();let primary=read(&store).unwrap()["manual"].clone();
        write_preferences(&store,&json!({"agent_manual":{"account":"b-first","harness":"codex-app","model":"app-model"}})).unwrap();
        let policy=crate::continuity::load_settings_with_conn(&store.conn);remove_account(&store,"b-first").unwrap();let value=read(&store).unwrap();
        assert_eq!(value["manual"],primary);assert_eq!(value["agent_manual"],json!({"account":"system-codex","harness":"codex-app","model":""}));
        assert_eq!(crate::continuity::load_settings_with_conn(&store.conn),policy);
        write_preferences(&store,&json!({"agent_manual":null})).unwrap();remove_account(&store,"a-first").unwrap();assert!(read(&store).unwrap()["agent_manual"].is_null());
    }
    #[test]
    fn missing_agent_account_clears_only_the_agent_default() {
        let store=fixture();let primary=read(&store).unwrap()["manual"].clone();
        let mut value=read(&store).unwrap();value["agent_manual"]=json!({"account":"gone","harness":"codex","model":"old"});
        store.conn.execute("UPDATE meta SET value=?1 WHERE key=?2",rusqlite::params![value.to_string(),KEY]).unwrap();
        let value=read(&store).unwrap();assert_eq!(value["manual"],primary);assert!(value["agent_manual"].is_null());
    }

}
