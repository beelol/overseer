//! Claude accounts that use an API key. Claude Code signs in to the Anthropic Console itself
//! (`claude auth login --console`), makes the key and keeps it in the account's own macOS Keychain
//! entry, so Overseer never sees, stores or passes on a key. It only keeps that the account uses
//! one, in the place of its plan.
//!
//! Such an account is billed per use. `refusal` is the one rule for that: Overseer never chooses
//! the account by itself, only the owner does. Every automatic choice (a start that names no
//! account, Auto, Swarm, Continuity, a usage limit, an account that was turned off, a delegated
//! agent, Overseer's own chat) asks it here or through `account_groups::usable_in` and
//! `account_groups::require_switch_allowed`.

use crate::server::ProtoError;
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension};

/// What is kept as the plan of an account that uses an API key.
pub const PLAN: &str = "api_key";
/// How every surface shows it, where a plan is shown.
pub const SHOWN: &str = "API key";
/// What its tooltip says.
pub const BILLING: &str = "Usage is billed per use by Anthropic";
/// The refusal when Overseer, not the owner, would choose the account.
pub const OWNER_ONLY_CODE: &str = "account_api_key";

/// Whether the sign-in method `claude auth status` reports is an API key (`api_key`, or
/// `api_key_helper` for a key the account's own settings fetch).
pub fn is_key_method(method: Option<&str>) -> bool {
    method.is_some_and(|m| m.starts_with("api"))
}

/// Whether the account used an API key when its sign-in was last read.
pub fn uses_key(conn: &Connection, profile_id: &str) -> Result<bool> {
    let plan: Option<Option<String>> = conn
        .query_row(
            "SELECT a.plan FROM account_shown a JOIN profiles p ON p.id = a.profile_id
             WHERE p.id = ?1 AND p.harness = 'claude'",
            [profile_id],
            |row| row.get(0),
        )
        .optional()?;

    Ok(plan.flatten().as_deref() == Some(PLAN))
}

/// Why Overseer can't choose this account by itself, or `None` when it can.
pub fn refusal(conn: &Connection, profile_id: &str) -> Result<Option<ProtoError>> {
    if !uses_key(conn, profile_id)? {
        return Ok(None);
    }

    let name = crate::account_groups::words_for(conn, profile_id);
    let why = format!("{name} uses an API key, which is billed per use. Overseer uses it only when you pick it yourself.");
    let data = serde_json::json!({"profile_id": profile_id, "account": name});

    Ok(Some(ProtoError::new(OWNER_ONLY_CODE, why).with_data(data)))
}

/// The refusing form of the rule.
pub fn require_automatic(conn: &Connection, profile_id: &str) -> Result<()> {
    match refusal(conn, profile_id)? {
        None => Ok(()),
        Some(refused) => Err(refused.into()),
    }
}

/// The quiet form of the rule. An account that can't be checked is not chosen.
pub fn may_choose(conn: &Connection, profile_id: &str) -> bool {
    matches!(refusal(conn, profile_id), Ok(None))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{Profile, Store};

    fn account(id: &str, harness: &str) -> Profile {
        Profile {
            id: id.into(),
            name: id.into(),
            harness: harness.into(),
            home: Some(format!("/nonexistent/{id}")),
            is_system: false,
            created_ms: 1,
            account: None,
        }
    }

    fn store() -> Store {
        let store = Store::open(std::path::Path::new(":memory:")).unwrap();
        for (id, harness, plan) in [
            ("key", "claude", Some(PLAN)),
            ("subscription", "claude", Some("max")),
            ("unread", "claude", None),
            ("chatgpt", "codex", Some("team")),
        ] {
            store.insert_profile(&account(id, harness)).unwrap();
            store.record_account_shown(id, None, plan, 1).unwrap();
        }
        store
    }

    #[test]
    fn overseer_never_chooses_an_account_with_an_api_key() {
        let store = store();
        let conn = &store.conn;

        assert!(!may_choose(conn, "key"));
        for other in ["subscription", "unread", "chatgpt"] {
            assert!(may_choose(conn, other), "{other}");
        }

        let refused = require_automatic(conn, "key").unwrap_err();
        assert_eq!(
            refused.downcast_ref::<ProtoError>().unwrap().code,
            OWNER_ONLY_CODE
        );
    }

    #[test]
    fn the_owner_can_still_use_it_and_automatic_choices_skip_it() {
        let store = store();
        let conn = &store.conn;

        crate::account_groups::require_usable(conn, "key").unwrap();
        crate::account_groups::require_owner_move(conn, "t-1", "key").unwrap();

        assert!(!crate::account_groups::usable_in(conn, "key", None));
        assert!(!crate::account_groups::usable_for_task(conn, "t-1", "key"));
        assert!(crate::account_groups::usable_for_task(
            conn,
            "t-1",
            "subscription"
        ));
    }

    #[test]
    fn signing_in_with_a_claude_account_again_lifts_the_rule() {
        let store = store();

        store
            .record_account_shown("key", None, Some("max"), 2)
            .unwrap();

        assert!(may_choose(&store.conn, "key"));
    }

    #[test]
    fn claude_codes_sign_in_methods_are_told_apart() {
        for key in ["api_key", "api_key_helper", "api-key"] {
            assert!(is_key_method(Some(key)), "{key}");
        }
        for other in [Some("claude.ai"), Some("oauth_token"), Some("none"), None] {
            assert!(!is_key_method(other), "{other:?}");
        }
    }

    #[test]
    fn it_is_shown_where_a_plan_is_with_what_it_costs() {
        let shown = crate::accounts::shown(&account("Work", "claude"), None, Some(PLAN));

        assert_eq!(shown["plan"], "API key");
        assert_eq!(shown["label"], "Claude API key · Work");
        assert_eq!(shown["tip"], BILLING);
    }

    /// The key stays in the Keychain entry of the account's own folder: no account's environment
    /// holds one, and no two accounts share a folder.
    #[test]
    fn a_key_stays_out_of_every_environment_and_other_accounts_folders() {
        let homes = tempfile::tempdir().unwrap();
        let env_of = |id: &str| {
            let mut profile = account(id, "claude");
            profile.home = Some(homes.path().join(id).display().to_string());
            crate::daemon::Daemon::profile_env(&profile)
        };

        let key = env_of("key");
        let subscription = env_of("subscription");

        assert_ne!(key["CLAUDE_CONFIG_DIR"], subscription["CLAUDE_CONFIG_DIR"]);
        for name in key.keys().chain(subscription.keys()) {
            assert!(!crate::adapters::forbidden_env(name), "{name}");
        }
        assert!(crate::adapters::forbidden_env("ANTHROPIC_API_KEY"));
    }
}
