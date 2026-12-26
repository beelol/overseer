//! What an agent in trouble can do now: offers name only accounts usable at this moment, and
//! Overseer tries each at most once for one stopped turn.

use crate::daemon::Daemon;
use crate::server::ProtoError;
use crate::store::{Profile, Run};
use anyhow::Result;
use serde_json::{json, Value};
use std::sync::Arc;

pub const SIGNED_OUT_CODE: &str = "account_signed_out";
pub const NOT_INSTALLED_CODE: &str = "agent_tool_not_installed";
pub const UNKNOWN_ACCOUNT_CODE: &str = "account_unknown";
pub const ALREADY_TRIED_CODE: &str = "continue_already_tried";
pub const STILL_WORKING_CODE: &str = "agent_still_working";

/// How often the accounts are compared with the ones the kept offers were made from.
const REFRESH_EVERY_MS: i64 = 1_000;

fn ensure(conn: &rusqlite::Connection) -> Result<()> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS overseer_trouble_offers(run_id TEXT PRIMARY KEY, kind TEXT NOT NULL, reason TEXT NOT NULL, offers TEXT NOT NULL, none_usable TEXT, mark TEXT NOT NULL, ts INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS overseer_continue_attempts(run_id TEXT NOT NULL, turn_id TEXT NOT NULL, account TEXT NOT NULL, ts INTEGER NOT NULL, outcome TEXT NOT NULL, mark TEXT NOT NULL, PRIMARY KEY(run_id, turn_id, account));")?;
    Ok(())
}

/// The harness an account's agent runs on.
fn harness_of(profile: &Profile) -> String {
    if profile.harness == "codex" { "codex-app".to_string() } else { profile.harness.clone() }
}

/// How many accounts a card offers.
const MOST_OFFERED: usize = 3;

/// Whether a trouble still stands: a silent agent still works, any other is still failed.
fn still_open(run: &Run, kind: &str) -> bool {
    if kind == "silent" { return crate::daemon::ACTIVE.contains(&run.status.as_str()); }
    run.status == "failed"
}

fn is_agent_account(profile: &Profile) -> bool {
    let cloud_or_local = ["claude", "codex", "opencode"].contains(&profile.harness.as_str());
    cloud_or_local && profile.id != crate::continuity::LOCAL_CODEX_PROFILE
}

/// What the owner can do when no account can take an agent.
#[derive(Default)]
struct Fixes {
    groups: Vec<(String, String)>,
    accounts: Vec<(String, String)>,
    sign_ins: Vec<(String, String)>,
}

impl Fixes {
    fn note(&mut self, profile: &Profile, refusal: &ProtoError) {
        let name = profile.name.clone();
        match refusal.data["reason"].as_str() {
            Some("group_off") => {
                let id = refusal.data["group_id"].as_str().unwrap_or_default().to_string();
                let group = refusal.data["group"].as_str().unwrap_or_default().to_string();
                if !self.groups.iter().any(|(known, _)| *known == id) { self.groups.push((id, group)); }
            }
            Some("account_off") => self.accounts.push((profile.id.clone(), name)),
            Some("signed_out") => self.sign_ins.push((profile.id.clone(), name)),
            _ => {}
        }
    }

    fn words(&self) -> String {
        let names = |list: &[(String, String)]| {
            let all: Vec<&str> = list.iter().map(|(_, name)| name.as_str()).collect();
            match all.split_last() {
                Some((last, rest)) if !rest.is_empty() => format!("{} or {last}", rest.join(", ")),
                _ => all.concat(),
            }
        };
        let mut steps = Vec::new();
        if !self.groups.is_empty() { steps.push(format!("turn on the group {}", names(&self.groups))); }
        if !self.accounts.is_empty() { steps.push(format!("turn on the account {}", names(&self.accounts))); }
        if !self.sign_ins.is_empty() { steps.push(format!("sign in to {}", names(&self.sign_ins))); }
        if steps.is_empty() { steps.push("turn on or sign in to another account in Accounts, or add one".to_string()); }
        format!("No other account can take this agent right now. You can {}.", steps.join(", or "))
    }

    fn typed(&self) -> Value {
        let list = |fix: &str, key: &str, items: &[(String, String)]| -> Vec<Value> {
            items.iter().map(|(id, name)| json!({"fix": fix, key: id, "name": name})).collect()
        };
        let mut fixes = list("turn_on_group", "group_id", &self.groups);
        fixes.extend(list("turn_on_account", "profile_id", &self.accounts));
        fixes.extend(list("sign_in", "profile_id", &self.sign_ins));
        json!({"words": self.words(), "fixes": fixes})
    }
}

impl Daemon {
    /// THE check of "usable right now", typed: on, its group on, its tool installed, not signed out.
    /// Offers, a continue and the picker's switch all ask it. An off account's sign-in is never
    /// read, and a sign-in not read yet refuses nothing.
    pub(crate) fn account_refusal_now(&self, profile: &Profile) -> Option<ProtoError> {
        let off = crate::account_groups::refusal(&self.store.lock().unwrap().conn, &profile.id);
        match off {
            Ok(None) => {}
            Ok(Some(refusal)) => return Some(refusal),
            Err(_) => return Some(crate::account_groups::removed_refusal(&profile.id)),
        }

        let tool = crate::handoff::harness_name(&profile.harness);
        if crate::adapters::resolve_program(&profile.harness).is_none() {
            let refusal = ProtoError::new(NOT_INSTALLED_CODE, format!("{tool} is not installed on this Mac"));
            return Some(refusal.with_data(json!({"profile_id": profile.id, "account": profile.name, "reason": "not_installed"})));
        }

        let status = self.profile_status(&profile.id);
        if status.as_ref().is_ok_and(|s| s["manual_only"] == true) {
            let refusal = ProtoError::new("manual_only", format!("{} requires manual selection for API billing", profile.name));
            return Some(refusal.with_data(json!({"profile_id":profile.id, "account":profile.name, "reason":"manual_only"})));
        }
        let signed_out = status.map(|s| s["logged_in"] == false).unwrap_or(true);
        if signed_out {
            let refusal = ProtoError::new(SIGNED_OUT_CODE, format!("{} is signed out", profile.name));
            return Some(refusal.with_data(json!({"profile_id": profile.id, "account": profile.name, "reason": "signed_out"})));
        }
        None
    }

    /// The accounts this agent can continue on now, its own group's first, and the owner's fixes
    /// for the others.
    fn accounts_for(&self, run: &Run) -> (Vec<Profile>, Fixes) {
        let family = crate::daemon::profile_harness(&run.harness).to_string();
        let mine = crate::account_groups::run_account(run);
        let mut others: Vec<Profile> = self.store.lock().unwrap().profiles().unwrap_or_default();
        others.retain(|p| p.id != mine && is_agent_account(p));
        {
            let store = self.store.lock().unwrap();
            let elsewhere = |p: &Profile| !crate::account_groups::same_group(&store.conn, &mine, &p.id);
            others.sort_by_key(|p| (elsewhere(p), p.harness != family, !p.is_system, p.created_ms));
        }

        let mut usable = Vec::new();
        let mut fixes = Fixes::default();
        for profile in others {
            if usable.len() == MOST_OFFERED { break; }
            if let Some(refusal) = self.account_refusal_now(&profile) {
                fixes.note(&profile, &refusal);
                continue;
            }
            let takes_agent = crate::handoff::overseer_target(self, run, &harness_of(&profile), Some(profile.id.clone()), None).is_ok();
            if takes_agent { usable.push(profile); }
        }
        (usable, fixes)
    }

    /// The offers for an agent in trouble, made now. `none` is set when no account is usable.
    pub(crate) fn trouble_offers_now(&self, run: &Run, kind: &str) -> (Vec<Value>, Value) {
        let mut offers = Vec::new();
        let mut none = Value::Null;
        match kind {
            "limit" | "signed_out" => {
                let (usable, fixes) = self.accounts_for(run);
                if usable.is_empty() { none = fixes.typed(); }
                let mine = crate::account_groups::run_account(run);
                for p in usable {
                    let name = crate::account_groups::account_words(&p);
                    let (group, own) = {
                        let store = self.store.lock().unwrap();
                        let group = crate::account_groups::group_of(&store.conn, &p.id).map(|g| g.name).unwrap_or_default();
                        (group, crate::account_groups::same_group(&store.conn, &mine, &p.id))
                    };
                    // Another group's account is the owner's to pick: Overseer never takes it by itself.
                    let label = if own { format!("Continue on {name}") } else { format!("Continue on {name} (in {group})") };
                    offers.push(json!({"action": "continue", "profile": p.id, "harness": p.harness, "name": name, "group": group, "own_group": own, "label": label}));
                }
                if kind == "limit" {
                    offers.push(json!({"action": "retry", "label": "Retry later on the same account"}));
                }
            }
            "failed" => offers.push(json!({"action": "retry", "label": "Retry"})),
            _ => {
                offers.push(json!({"action": "message", "label": "Ask what it is doing"}));
                offers.push(json!({"action": "stop", "label": "Stop it"}));
            }
        }
        (offers, none)
    }

    /// Keeps a trouble's offers with the account state (`mark`) they were made from.
    pub(crate) fn keep_trouble_offers(&self, run_id: &str, kind: &str, reason: &str, offers: &[Value], none: &Value, mark: &str) -> Result<()> {
        let store = self.store.lock().unwrap();
        ensure(&store.conn)?;
        let none_text = if none.is_null() { None } else { Some(none.to_string()) };
        store.conn.execute("INSERT OR REPLACE INTO overseer_trouble_offers(run_id, kind, reason, offers, none_usable, mark, ts) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![run_id, kind, reason, serde_json::to_string(offers)?, none_text, mark, crate::daemon::now()])?;
        Ok(())
    }

    /// A trouble card as it is read: the kept offers, less any whose account went off since.
    pub(crate) fn trouble_card_now(&self, card: &mut Value) {
        if card["kind"] != "trouble" { return; }
        let agent = card["agent"].as_str().unwrap_or_default().to_string();
        let open = self.run(&agent).is_ok_and(|run| still_open(&run, card["trouble"].as_str().unwrap_or_default()));

        let store = self.store.lock().unwrap();
        let kept: Option<(String, String, Option<String>)> = if open && ensure(&store.conn).is_ok() {
            store.conn.query_row("SELECT kind, offers, none_usable FROM overseer_trouble_offers WHERE run_id=?1", [&agent], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).ok()
        } else { None };
        let Some((kind, offers, none)) = kept.filter(|(kind, _, _)| card["trouble"] == kind.as_str()) else {
            card["offers"] = json!([]);
            return;
        };

        let offers: Vec<Value> = serde_json::from_str(&offers).unwrap_or_default();
        let offered = offers.iter().filter(|o| o["action"] == "continue").count();
        let live: Vec<Value> = offers.into_iter()
            .filter(|o| o["profile"].as_str().is_none_or(|p| crate::account_groups::usable_in(&store.conn, p, None)))
            .collect();
        let left = live.iter().filter(|o| o["action"] == "continue").count();
        card["offers"] = json!(live);

        let none: Value = none.and_then(|text| serde_json::from_str(&text).ok()).unwrap_or(Value::Null);
        if left == 0 && matches!(kind.as_str(), "limit" | "signed_out") {
            // Offers made a moment ago and all gone since: the refresh has not said why yet.
            card["none_usable"] = if offered > 0 || none.is_null() { Fixes::default().typed() } else { none };
        }
    }

    /// The same for every card of a list of conversation messages.
    pub(crate) fn trouble_cards_now(&self, messages: &mut [Value]) {
        for message in messages.iter_mut() {
            if message["card"]["kind"] == "trouble" { self.trouble_card_now(&mut message["card"]); }
        }
    }

    /// The stored account state the offers depend on. A change makes the kept offers again.
    pub(crate) fn account_state_mark(&self) -> Result<String> {
        let store = self.store.lock().unwrap();
        let groups = crate::account_groups::listing(&store.conn)?;
        let accounts: Vec<Value> = store.profiles()?.into_iter().map(|p| json!([p.id, p.harness, p.account])).collect();
        Ok(json!([groups, accounts]).to_string())
    }

    /// Makes the kept offers again when the accounts changed, and tells the agent's chat.
    pub(crate) fn refresh_trouble_offers(self: &Arc<Self>) -> Result<()> {
        static LAST_MS: std::sync::Mutex<i64> = std::sync::Mutex::new(0);
        let now = crate::daemon::now();
        {
            let mut last = LAST_MS.lock().unwrap_or_else(|e| e.into_inner());
            if now - *last < REFRESH_EVERY_MS { return Ok(()); }
            *last = now;
        }
        let kept: Vec<(String, String, String, String, Option<String>, String)> = {
            let store = self.store.lock().unwrap();
            ensure(&store.conn)?;
            let mut stmt = store.conn.prepare("SELECT run_id, kind, reason, offers, none_usable, mark FROM overseer_trouble_offers")?;
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        if kept.is_empty() { return Ok(()); }
        let mark = self.account_state_mark()?;

        for (run_id, kind, reason, offers, none, made_from) in kept {
            // A trouble that is over offers nothing, whatever the accounts do later.
            let run = self.run(&run_id).ok().filter(|run| still_open(run, &kind));
            let Some(run) = run else {
                self.store.lock().unwrap().conn.execute("DELETE FROM overseer_trouble_offers WHERE run_id=?1", [&run_id])?;
                continue;
            };
            if made_from == mark { continue; }
            let (now_offers, now_none) = self.trouble_offers_now(&run, &kind);
            self.keep_trouble_offers(&run.id, &kind, &reason, &now_offers, &now_none, &mark)?;

            let was_none: Value = none.and_then(|text| serde_json::from_str(&text).ok()).unwrap_or(Value::Null);
            let same = serde_json::to_string(&now_offers)? == offers && now_none == was_none;
            if same { continue; }
            let choices = if kind == "limit" { self.limit_choices(&run) } else { Value::Null };
            let (resets_at_ms, resets_text) = if kind == "limit" { self.limit_reset_of(&run.id) } else { (None, None) };
            self.emit(Some(&run.task_id), Some(&run.id), "trouble", "daemon", "exact", json!({"kind": kind, "reason": reason, "offers": now_offers, "none_usable": now_none,
                "choices": choices, "resets_at_ms": resets_at_ms, "resets_text": resets_text, "refreshed": true}))?;
        }
        Ok(())
    }

    // ------------------------------------------------------------------ one try per account

    /// The account a continue names, as the attempts are counted.
    fn continue_account(&self, a: &Value) -> Result<(Option<Profile>, String)> {
        let named = a["profile"].as_str().or(a["profile_id"].as_str()).filter(|p| !p.is_empty());
        let Some(named) = named else {
            let same = format!("same:{}:{}", a["harness"].as_str().unwrap_or(""), a["model"].as_str().unwrap_or(""));
            return Ok((None, same));
        };
        let profiles = self.store.lock().unwrap().profiles()?;
        let found = profiles.into_iter().find(|p| p.id == named || p.name.eq_ignore_ascii_case(named));
        match found {
            Some(profile) => { let key = profile.id.clone(); Ok((Some(profile), key)) }
            None => Err(ProtoError::new(UNKNOWN_ACCOUNT_CODE, format!("There is no account named {named}. Read the accounts tool for the accounts there are."))
                .with_data(json!({"named": named})).into()),
        }
    }

    /// The turn a continue would send on: the agent's latest one. A new turn is a new stop.
    fn stopped_turn(&self, run: &Run) -> Result<String> {
        Ok(self.store.lock().unwrap().turns(&run.id)?.pop().map(|t| t.id).unwrap_or_default())
    }

    /// A continue needs a stopped agent and a usable account not yet tried for this stop.
    pub(crate) fn check_continue(&self, a: &Value, run: &Run) -> Result<String> {
        let working = crate::daemon::ACTIVE.contains(&run.status.as_str()) && !crate::handoff::WAITING.contains(&run.status.as_str());
        if working {
            return Err(ProtoError::new(STILL_WORKING_CODE, format!("{} is still working; stop it first", run.title)).with_data(json!({"agent": run.id})).into());
        }

        let (profile, account) = self.continue_account(a)?;
        if let Some(refusal) = profile.as_ref().and_then(|p| self.account_refusal_now(p)) {
            let fix = match refusal.data["reason"].as_str() {
                Some("manual_only") => "The owner can select it manually. Choose another usable account.",
                Some("signed_out") => "It was not tried. Ask the owner to sign in to it, or choose an account the accounts tool lists as usable.",
                _ => "It was not tried. Ask the owner to turn it on in Accounts, or choose an account the accounts tool lists as usable.",
            };
            return Err(ProtoError::new(refusal.code, format!("{}. {fix}", refusal.message)).with_data(refusal.data).into());
        }

        let turn = self.stopped_turn(run)?;
        let mark = self.account_state_mark()?;
        let tried: Option<String> = {
            use rusqlite::OptionalExtension;
            let store = self.store.lock().unwrap();
            ensure(&store.conn)?;
            store.conn.query_row("SELECT outcome FROM overseer_continue_attempts WHERE run_id=?1 AND turn_id=?2 AND account=?3 AND (outcome='continued' OR mark=?4)",
                rusqlite::params![run.id, turn, account, mark], |r| r.get(0)).optional()?
        };
        if let Some(outcome) = tried {
            let name = profile.as_ref().map(|p| p.name.clone()).unwrap_or_else(|| "the same account".to_string());
            let message = format!("{} was already sent to {name} for this stop ({outcome}); it is not tried there again. Try an account not tried yet, or tell the owner none is left.", run.title);
            return Err(ProtoError::new(ALREADY_TRIED_CODE, message).with_data(json!({"agent": run.id, "account": account, "outcome": outcome})).into());
        }
        Ok(account)
    }

    /// Overseer acting with no word from the owner keeps the agent in its group (AC-322).
    pub(crate) fn check_continue_group(&self, a: &Value, run: &Run) -> Result<()> {
        let (profile, _) = self.continue_account(a)?;
        let Some(profile) = profile else { return Ok(()) };
        let refused = crate::account_groups::require_own_group(&self.store.lock().unwrap().conn, run, &profile.id);
        let Err(error) = refused else { return Ok(()) };
        let Some(typed) = error.downcast_ref::<ProtoError>() else { return Err(error) };
        let fix = "It was not tried. Tell the owner it is there, or choose an account in the agent's own group.";
        Err(ProtoError::new(typed.code, format!("{} {fix}", typed.message)).with_data(typed.data.clone()).into())
    }

    /// Takes this account's one try for this stop. A refused try returns when the accounts change.
    pub(crate) fn claim_continue(&self, a: &Value, run: &Run) -> Result<(String, String)> {
        let account = self.check_continue(a, run)?;
        let turn = self.stopped_turn(run)?;
        let mark = self.account_state_mark()?;
        let claimed = {
            let store = self.store.lock().unwrap();
            store.conn.execute("INSERT INTO overseer_continue_attempts(run_id, turn_id, account, ts, outcome, mark) VALUES(?1, ?2, ?3, ?4, 'tried', ?5)
                 ON CONFLICT(run_id, turn_id, account) DO UPDATE SET ts=excluded.ts, outcome='tried', mark=excluded.mark
                 WHERE outcome != 'continued' AND mark != excluded.mark",
                rusqlite::params![run.id, turn, account, crate::daemon::now(), mark])?
        };
        if claimed == 0 {
            let message = format!("{} is already being sent there for this stop; it is not tried twice.", run.title);
            return Err(ProtoError::new(ALREADY_TRIED_CODE, message).with_data(json!({"agent": run.id, "account": account, "outcome": "tried"})).into());
        }
        Ok((turn, account))
    }

    /// How the one try ended: `continued`, or `refused` by the daemon.
    pub(crate) fn settle_continue(&self, run_id: &str, turn: &str, account: &str, outcome: &str) -> Result<()> {
        let store = self.store.lock().unwrap();
        store.conn.execute("UPDATE overseer_continue_attempts SET outcome=?4 WHERE run_id=?1 AND turn_id=?2 AND account=?3", rusqlite::params![run_id, turn, account, outcome])?;
        Ok(())
    }

    // ------------------------------------------------------------------ the accounts tool

    /// One line for the accounts tool.
    pub(crate) fn account_line(&self, profile: &Profile) -> String {
        let (group, group_on, account_on) = {
            let store = self.store.lock().unwrap();
            let group = crate::account_groups::group_of(&store.conn, &profile.id).ok();
            let on = crate::account_groups::account_enabled(&store.conn, &profile.id).unwrap_or(false);
            (group.as_ref().map(|g| g.name.clone()).unwrap_or_default(), group.is_some_and(|g| g.enabled), on)
        };
        let refusal = self.account_refusal_now(profile);
        let reason = refusal.as_ref().and_then(|r| r.data["reason"].as_str());
        // An off account's sign-in is not read, so it is not known.
        let signed = match reason {
            None => "signed in",
            Some("signed_out") => "signed out",
            Some("not_installed") => "tool not installed",
            Some("manual_only") => "signed in for manual use only",
            _ => "sign-in not read",
        };
        let usable = if refusal.is_none() { "usable" } else { "not usable" };
        let switch = |on: bool| if on { "on" } else { "off" };
        format!("{} · {} · {} · {} · group {} ({}) · account {} · {signed} · {usable}", profile.id, profile.name, profile.harness,
            if profile.is_system { "default" } else { "other" }, group, switch(group_on), switch(account_on))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(id: &str, name: &str) -> Profile {
        Profile { id: id.into(), name: name.into(), harness: "claude".into(), home: None, is_system: false, created_ms: 0, account: None }
    }

    fn refusal(reason: &str) -> ProtoError {
        ProtoError::new("test", "refused").with_data(json!({"reason": reason, "group_id": "g-work", "group": "Work"}))
    }

    #[test]
    fn with_no_account_the_words_name_what_the_owner_can_do() {
        let mut fixes = Fixes::default();
        fixes.note(&profile("a", "Claude A"), &refusal("group_off"));
        fixes.note(&profile("b", "Claude B"), &refusal("group_off"));
        fixes.note(&profile("c", "Claude C"), &refusal("account_off"));
        fixes.note(&profile("d", "Claude D"), &refusal("signed_out"));
        fixes.note(&profile("e", "Claude E"), &refusal("not_installed"));
        fixes.note(&profile("f", "Claude F"), &refusal("signed_out"));
        fixes.note(&profile("g", "Claude G"), &refusal("signed_out"));

        assert_eq!(fixes.words(), "No other account can take this agent right now. You can turn on the group Work, or turn on the account Claude C, or sign in to Claude D, Claude F or Claude G.");
        assert_eq!(fixes.typed()["fixes"], json!([
            {"fix": "turn_on_group", "group_id": "g-work", "name": "Work"},
            {"fix": "turn_on_account", "profile_id": "c", "name": "Claude C"},
            {"fix": "sign_in", "profile_id": "d", "name": "Claude D"},
            {"fix": "sign_in", "profile_id": "f", "name": "Claude F"},
            {"fix": "sign_in", "profile_id": "g", "name": "Claude G"},
        ]));
    }

    #[test]
    fn with_nothing_to_turn_on_the_words_point_at_accounts() {
        let words = Fixes::default().words();
        assert_eq!(words, "No other account can take this agent right now. You can turn on or sign in to another account in Accounts, or add one.");
    }
}
