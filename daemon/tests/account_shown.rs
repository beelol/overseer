//! AC-235: every surface names the account an agent runs on, as its harness reports it: the
//! provider and plan, the email with its local part shortened, and whose login it is. Uses the
//! SYNTHETIC account CLI (fixtures/fake-harness/account-cli.js); no real login is read.

mod common;
use common::*;
use serde_json::{json, Value};

fn fixture(name: &str) -> String {
    repo_root().join("fixtures").join(name).display().to_string()
}

struct Lab { d: Daemon, _t: tempfile::TempDir, next: std::path::PathBuf }

fn lab() -> Lab {
    let t = tmp();
    let sys = t.path().join("desktop-home");
    std::fs::create_dir_all(&sys).unwrap();
    let next = t.path().join("next-login");
    let cli = fixture("fake-harness/account-cli.js");
    let d = Daemon::start(&[("OVERSEER_CODEX_PATH", &cli), ("OVERSEER_CLAUDE_PATH", &cli), ("OVERSEER_TEST_SYSTEM_HOME", sys.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME"), ("FIXTURE_LOGIN_ACCOUNT_FILE", next.to_str().unwrap())]);
    Lab { d, _t: t, next }
}

impl Lab {
    fn sign_in(&self, id: &str, who: &str) {
        std::fs::write(&self.next, who).unwrap();
        let cmd = self.d.call("profile.login_command", json!({"id": id}));
        let mut c = std::process::Command::new(cmd["program"].as_str().unwrap());
        c.args(cmd["args"].as_array().unwrap().iter().map(|a| a.as_str().unwrap())).env("FIXTURE_LOGIN_ACCOUNT_FILE", &self.next);
        for (k, v) in cmd["env"].as_object().unwrap() { c.env(k, v.as_str().unwrap()); }
        assert!(c.status().unwrap().success());
    }
    fn account(&self, id: &str) -> Value {
        self.d.call("state", json!({}))["profiles"].as_array().unwrap().iter().find(|p| p["id"] == id).unwrap()["account"].clone()
    }
}

#[test]
fn ac235_the_default_login_and_a_named_account_show_provider_plan_and_shortened_email() {
    let lab = lab();
    let d = &lab.d;
    // Before any read: its first label, the provider's name, never "Your login" or "Mac's default login".
    assert_eq!(lab.account("system-claude")["label"], "Claude");
    let work = d.call("account.create", json!({"provider": "openai", "name": "Work ChatGPT"}))["account"]["id"].as_str().unwrap().to_string();
    assert_eq!(lab.account(&work)["label"], "ChatGPT · Work ChatGPT");

    lab.sign_in("system-claude", "samuel:max:samuel@work.example");
    lab.sign_in(&work, "worker:team:worker@acme.example");
    let cursor = d.call("state", json!({}))["cursor"].as_i64().unwrap();
    assert_eq!(d.call("profile.status", json!({"id": "system-claude"}))["logged_in"], true);
    assert_eq!(d.call("profile.status", json!({"id": work}))["logged_in"], true);

    let mac = lab.account("system-claude");
    // This computer's sign-in is named by its own account; whose sign-in it is goes in the tooltip.
    assert_eq!(mac["label"], "Claude Max · sam…@work.example");
    assert_eq!(mac["name"], "sam…@work.example");
    assert_eq!(mac["tip"], "This computer's sign-in");
    assert_eq!(mac["short"], "Claude Max · sam…@work.example");
    assert_eq!((mac["provider"].as_str(), mac["plan"].as_str(), mac["email"].as_str(), mac["default"].as_bool()), (Some("Claude"), Some("Max"), Some("sam…@work.example"), Some(true)));
    // The Codex account comes from Codex's own account read (app-server `account/read`).
    let named = lab.account(&work);
    assert_eq!(named["label"], "ChatGPT Team · wor…@acme.example · Work ChatGPT");
    assert_eq!(named["default"], false);
    // account.list carries the same, and the full address is never stored or sent.
    let list = d.call("account.list", json!({}));
    let listed = list["accounts"].as_array().unwrap().iter().find(|a| a["id"] == "system-claude").unwrap();
    assert_eq!(listed["account"], mac);
    let everything = format!("{}{}{}", d.call("state", json!({})), list, d.call("profile.list", json!({})));
    assert!(!everything.contains("samuel@work.example") && !everything.contains("worker@acme.example"), "a full address left the daemon");
    assert!(!everything.contains("Your login"));
    // The change reached every client as a profile event; reading it again changes nothing.
    let events = d.call("events.list", json!({"after": cursor}));
    let changed = |events: &Value| events.as_array().map(|e| e.iter().filter(|e| e["kind"] == "profile" && e["payload"]["action"] == "account").count()).unwrap_or(0);
    assert_eq!(changed(&events["events"]), 2, "{events}");
    let again = d.call("state", json!({}))["cursor"].as_i64().unwrap();
    d.call("profile.status", json!({"id": "system-claude"}));
    assert_eq!(changed(&d.call("events.list", json!({"after": again}))["events"]), 0);

    // This computer's sign-in switches accounts: its name follows; signing out leaves no email.
    lab.sign_in("system-claude", "ana:pro:ana.silva@work.example");
    d.call("profile.status", json!({"id": "system-claude"}));
    assert_eq!(lab.account("system-claude")["label"], "Claude Pro · ana…@work.example");
    assert!(!format!("{}", d.call("state", json!({}))).contains("default login"), "no hard-coded name for this computer's sign-in");
    d.call("profile.logout", json!({"id": work}));
    d.call("profile.status", json!({"id": work}));
    assert_eq!(lab.account(&work)["label"], "ChatGPT · Work ChatGPT");
    // Signed in again as the same account: named again at once.
    lab.sign_in(&work, "worker:team:worker@acme.example");
    d.call("profile.status", json!({"id": work}));
    assert_eq!(lab.account(&work)["label"], "ChatGPT Team · wor…@acme.example · Work ChatGPT");
}

/// Every account has a label on disk: this computer's sign-in is labelled by its
/// account's email when it is first read, the owner can rename it like any account, and no account
/// is added or renamed without a label.
#[test]
fn every_account_has_a_label_this_computers_sign_in_too() {
    let lab = lab();
    let d = &lab.d;
    let name = |id: &str| d.call("account.list", json!({}))["accounts"].as_array().unwrap().iter().find(|a| a["id"] == id).unwrap()["name"].clone();
    assert_eq!(name("system-claude"), "Claude", "its first label: the provider's name");
    lab.sign_in("system-claude", "samuel:max:samuel@work.example");
    d.call("profile.status", json!({"id": "system-claude"}));
    assert_eq!(name("system-claude"), "sam…@work.example", "labelled by its account's email once read");
    d.call("profile.rename", json!({"id": "system-claude", "name": "Personal"}));
    d.call("profile.status", json!({"id": "system-claude"}));
    assert_eq!(name("system-claude"), "Personal", "the owner's label stays");
    let shown = lab.account("system-claude");
    assert_eq!((shown["name"].as_str(), shown["plan"].as_str(), shown["email"].as_str()), (Some("Personal"), Some("Max"), Some("sam…@work.example")));
    for bad in ["", "   ", &"x".repeat(41)] {
        assert!(d.try_call("profile.rename", json!({"id": "system-claude", "name": bad})).is_err(), "rename to {bad:?} refused");
        assert!(d.try_call("account.create", json!({"provider": "anthropic", "name": bad})).is_err(), "add with {bad:?} refused");
    }
    assert_eq!(name("system-claude"), "Personal");
}

/// An Ultra account: `claude auth status` says "max", Claude Code's own account record says
/// "Ultra" (`oauthAccount.planDisplayName`, fixtures/claude-config). Every surface shows Ultra;
/// with no such record the plan is still the auth status's.
#[test]
fn a_claude_account_shows_the_plan_claude_code_names_in_its_own_record() {
    let lab = lab();
    let d = &lab.d;
    lab.sign_in("system-claude", "samuel:max:samuel@work.example");
    assert_eq!(d.call("profile.status", json!({"id": "system-claude"}))["logged_in"], true);
    assert_eq!(lab.account("system-claude")["plan"], "Max", "no account record yet: the auth status's plan");
    // This computer's sign-in keeps its record in its config folder here (OVERSEER_TEST_SYSTEM_HOME).
    let folder = d.call("profile.login_command", json!({"id": "system-claude"}))["env"]["CLAUDE_CONFIG_DIR"].as_str().unwrap().to_string();
    std::fs::copy(fixture("claude-config/oauth-account-2.1.311.json"), std::path::Path::new(&folder).join(".claude.json")).unwrap();
    d.call("profile.status", json!({"id": "system-claude"}));
    let shown = lab.account("system-claude");
    assert_eq!(shown["plan"], "Ultra", "{shown}");
    assert_eq!(shown["label"], "Claude Ultra · sam…@work.example");
}

/// This computer's Claude sign-in expired: Claude Code's `auth status --json` says `"loggedIn":
/// false` (its real 2.1.332 answer, fixtures/claude-config) while its `.claude.json` still holds
/// the old account's record. It reads "Not signed in" (no email, its first label again), and a
/// task Overseer starts goes to a signed-in account instead. A label the owner gave it stays.
#[test]
fn an_expired_claude_sign_in_reads_not_signed_in_and_is_not_picked() {
    let lab = lab();
    let d = &lab.d;
    lab.sign_in("system-claude", "samuel:max:samuel@work.example");
    assert_eq!(d.call("profile.status", json!({"id": "system-claude"}))["logged_in"], true);
    assert_eq!(lab.account("system-claude")["label"], "Claude Max · sam…@work.example");
    // The login expires: its credential is gone, its account record stays.
    let folder = std::path::PathBuf::from(d.call("profile.login_command", json!({"id": "system-claude"}))["env"]["CLAUDE_CONFIG_DIR"].as_str().unwrap());
    std::fs::copy(fixture("claude-config/oauth-account-2.1.311.json"), folder.join(".claude.json")).unwrap();
    std::fs::remove_file(folder.join(".fixture-login.json")).unwrap();
    let status = d.call("profile.status", json!({"id": "system-claude"}));
    assert_eq!(status["logged_in"], false, "{status}");
    let mac = lab.account("system-claude");
    assert_eq!((mac["label"].as_str(), mac["name"].as_str(), mac["email"].as_str(), mac["plan"].as_str()), (Some("Claude"), Some("Claude"), None, None), "{mac}");
    assert_eq!(mac["tip"], "This computer's sign-in");
    assert!(!mac.to_string().contains("sam"), "{mac}");

    // A task Overseer starts takes a signed-in Claude account, not the expired one.
    let work = d.call("account.create", json!({"provider": "anthropic", "name": "Work Claude"}))["account"]["id"].as_str().unwrap().to_string();
    lab.sign_in(&work, "worker:team:worker@acme.example");
    assert_eq!(d.call("profile.status", json!({"id": work}))["logged_in"], true);
    let files = tmp();
    let repo = repo(&files.path().join("repo"));
    let started = d.call("task.create", json!({"repo": repo, "harness": "claude", "prompt": "say hi", "title": "o", "started_by": "overseer"}));
    let run = run_id(&started);
    assert_eq!(d.run(&run)["profile_id"], work.as_str());
    d.wait_done(&run, 30);

    // Signed in again: named by its email again. Renamed by the owner, it keeps that label signed out.
    lab.sign_in("system-claude", "samuel:max:samuel@work.example");
    d.call("profile.status", json!({"id": "system-claude"}));
    assert_eq!(lab.account("system-claude")["name"], "sam…@work.example");
    d.call("profile.rename", json!({"id": "system-claude", "name": "Personal"}));
    std::fs::remove_file(folder.join(".fixture-login.json")).unwrap();
    assert_eq!(d.call("profile.status", json!({"id": "system-claude"}))["logged_in"], false);
    let renamed = lab.account("system-claude");
    assert_eq!((renamed["label"].as_str(), renamed["email"].as_str()), (Some("Claude · Personal"), None), "{renamed}");
}

/// Every client asks for every account's status often: Overseer asks Claude Code once, and again
/// only when its sign-in files changed (here, a sign-out).
#[test]
fn claude_is_asked_for_its_sign_in_once_until_its_files_change() {
    let t = tmp();
    let sys = t.path().join("desktop-home");
    std::fs::create_dir_all(sys.join(".claude")).unwrap();
    let counter = t.path().join("auth-reads");
    let cli = fixture("fake-harness/claude-fixture.js");
    let d = Daemon::start(&[("OVERSEER_CLAUDE_PATH", &cli), ("OVERSEER_TEST_SYSTEM_HOME", sys.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_AUTH_COUNTER_FILE"), ("CLAUDE_FIXTURE_AUTH_COUNTER_FILE", counter.to_str().unwrap())]);
    let reads = || std::fs::read_to_string(&counter).map(|n| n.trim().parse::<u32>().unwrap()).unwrap_or(0);
    let before = reads();
    for _ in 0..5 {
        assert_eq!(d.call("profile.status", json!({"id": "system-claude"}))["logged_in"], true);
    }
    assert_eq!(reads() - before, 1, "one read for five status calls");
    std::fs::write(sys.join(".claude/signed-out"), "synthetic").unwrap();
    assert_eq!(d.call("profile.status", json!({"id": "system-claude"}))["logged_in"], false);
    assert_eq!(reads() - before, 2);
}
