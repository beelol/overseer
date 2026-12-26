//! AC-235: account labels as harnesses report them. SYNTHETIC account CLI; no real login.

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
    // Before any read: the provider's name.
    assert_eq!(lab.account("system-claude")["label"], "Claude");
    let work = d.call("account.create", json!({"provider": "openai", "name": "Work ChatGPT"}))["account"]["id"].as_str().unwrap().to_string();
    assert_eq!(lab.account(&work)["label"], "ChatGPT · Work ChatGPT");

    lab.sign_in("system-claude", "samuel:max:samuel@work.example");
    lab.sign_in(&work, "worker:team:worker@acme.example");
    let cursor = d.call("state", json!({}))["cursor"].as_i64().unwrap();
    assert_eq!(d.call("profile.status", json!({"id": "system-claude"}))["logged_in"], true);
    assert_eq!(d.call("profile.status", json!({"id": work}))["logged_in"], true);

    let mac = lab.account("system-claude");
    assert_eq!(mac["label"], "Claude Max · sam…@work.example");
    assert_eq!(mac["name"], "sam…@work.example");
    assert_eq!(mac["tip"], "This computer's sign-in");
    assert_eq!(mac["short"], "Claude Max · sam…@work.example");
    assert_eq!((mac["provider"].as_str(), mac["plan"].as_str(), mac["email"].as_str(), mac["default"].as_bool()), (Some("Claude"), Some("Max"), Some("sam…@work.example"), Some(true)));
    let named = lab.account(&work);
    assert_eq!(named["label"], "ChatGPT Team · wor…@acme.example · Work ChatGPT");
    assert_eq!(named["default"], false);
    // Full address never leaves the daemon.
    let list = d.call("account.list", json!({}));
    let listed = list["accounts"].as_array().unwrap().iter().find(|a| a["id"] == "system-claude").unwrap();
    assert_eq!(listed["account"], mac);
    let everything = format!("{}{}{}", d.call("state", json!({})), list, d.call("profile.list", json!({})));
    assert!(!everything.contains("samuel@work.example") && !everything.contains("worker@acme.example"), "a full address left the daemon");
    assert!(!everything.contains("Your login"));
    // One profile event per change.
    let events = d.call("events.list", json!({"after": cursor}));
    let changed = |events: &Value| events.as_array().map(|e| e.iter().filter(|e| e["kind"] == "profile" && e["payload"]["action"] == "account").count()).unwrap_or(0);
    assert_eq!(changed(&events["events"]), 2, "{events}");
    let again = d.call("state", json!({}))["cursor"].as_i64().unwrap();
    d.call("profile.status", json!({"id": "system-claude"}));
    assert_eq!(changed(&d.call("events.list", json!({"after": again}))["events"]), 0);

    // Switch accounts, then sign out.
    lab.sign_in("system-claude", "ana:pro:ana.silva@work.example");
    d.call("profile.status", json!({"id": "system-claude"}));
    assert_eq!(lab.account("system-claude")["label"], "Claude Pro · ana…@work.example");
    assert!(!format!("{}", d.call("state", json!({}))).contains("default login"), "no hard-coded name for this computer's sign-in");
    d.call("profile.logout", json!({"id": work}));
    d.call("profile.status", json!({"id": work}));
    assert_eq!(lab.account(&work)["label"], "ChatGPT · Work ChatGPT");
    lab.sign_in(&work, "worker:team:worker@acme.example");
    d.call("profile.status", json!({"id": work}));
    assert_eq!(lab.account(&work)["label"], "ChatGPT Team · wor…@acme.example · Work ChatGPT");
}

/// Every account has a label; the owner's label stays.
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

/// The plan comes from Claude Code's account record ("Ultra"), else auth status ("Max").
#[test]
fn a_claude_account_shows_the_plan_claude_code_names_in_its_own_record() {
    let lab = lab();
    let d = &lab.d;
    lab.sign_in("system-claude", "samuel:max:samuel@work.example");
    assert_eq!(d.call("profile.status", json!({"id": "system-claude"}))["logged_in"], true);
    assert_eq!(lab.account("system-claude")["plan"], "Max", "no account record yet: the auth status's plan");
    let folder = d.call("profile.login_command", json!({"id": "system-claude"}))["env"]["CLAUDE_CONFIG_DIR"].as_str().unwrap().to_string();
    std::fs::copy(fixture("claude-config/oauth-account-2.1.311.json"), std::path::Path::new(&folder).join(".claude.json")).unwrap();
    d.call("profile.status", json!({"id": "system-claude"}));
    let shown = lab.account("system-claude");
    assert_eq!(shown["plan"], "Ultra", "{shown}");
    assert_eq!(shown["label"], "Claude Ultra · sam…@work.example");
}

/// Expired sign-in (`loggedIn: false`, old record left): "Not signed in", and not picked.
#[test]
fn an_expired_claude_sign_in_reads_not_signed_in_and_is_not_picked() {
    let lab = lab();
    let d = &lab.d;
    lab.sign_in("system-claude", "samuel:max:samuel@work.example");
    assert_eq!(d.call("profile.status", json!({"id": "system-claude"}))["logged_in"], true);
    assert_eq!(lab.account("system-claude")["label"], "Claude Max · sam…@work.example");
    // Expire the login.
    let folder = std::path::PathBuf::from(d.call("profile.login_command", json!({"id": "system-claude"}))["env"]["CLAUDE_CONFIG_DIR"].as_str().unwrap());
    std::fs::copy(fixture("claude-config/oauth-account-2.1.311.json"), folder.join(".claude.json")).unwrap();
    std::fs::remove_file(folder.join(".fixture-login.json")).unwrap();
    let status = d.call("profile.status", json!({"id": "system-claude"}));
    assert_eq!(status["logged_in"], false, "{status}");
    let mac = lab.account("system-claude");
    assert_eq!((mac["label"].as_str(), mac["name"].as_str(), mac["email"].as_str(), mac["plan"].as_str()), (Some("Claude"), Some("Claude"), None, None), "{mac}");
    assert_eq!(mac["tip"], "This computer's sign-in");
    assert!(!mac.to_string().contains("sam"), "{mac}");

    let work = d.call("account.create", json!({"provider": "anthropic", "name": "Work Claude"}))["account"]["id"].as_str().unwrap().to_string();
    lab.sign_in(&work, "worker:team:worker@acme.example");
    assert_eq!(d.call("profile.status", json!({"id": work}))["logged_in"], true);
    let files = tmp();
    let repo = repo(&files.path().join("repo"));
    let started = d.call("task.create", json!({"repo": repo, "harness": "claude", "prompt": "say hi", "title": "o", "started_by": "overseer"}));
    let run = run_id(&started);
    assert_eq!(d.run(&run)["profile_id"], work.as_str());
    d.wait_done(&run, 30);

    // Signed in again; an owner's label survives sign-out.
    lab.sign_in("system-claude", "samuel:max:samuel@work.example");
    d.call("profile.status", json!({"id": "system-claude"}));
    assert_eq!(lab.account("system-claude")["name"], "sam…@work.example");
    d.call("profile.rename", json!({"id": "system-claude", "name": "Personal"}));
    std::fs::remove_file(folder.join(".fixture-login.json")).unwrap();
    assert_eq!(d.call("profile.status", json!({"id": "system-claude"}))["logged_in"], false);
    let renamed = lab.account("system-claude");
    assert_eq!((renamed["label"].as_str(), renamed["email"].as_str()), (Some("Claude · Personal"), None), "{renamed}");
}

/// Claude Code is asked once until its sign-in files change.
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

/// A concurrent expiry can occur after the CLI captured its answer but before it exits.
/// The next check must not reuse that old answer for the new sign-in files.
#[test]
fn claude_expiring_during_a_read_is_checked_again() {
    use std::os::unix::fs::PermissionsExt;
    let t = tmp();
    let sys = t.path().join("desktop-home");
    std::fs::create_dir_all(sys.join(".claude")).unwrap();
    let wrapper = t.path().join("expire-after-read");
    std::fs::write(&wrapper, r#"#!/bin/sh
"$STATUS_FIXTURE" "$@"
result=$?
if [ "$1" = auth ] && [ "$2" = status ]; then
    [ "$CLAUDE_CONFIG_DIR" = "$EXPECTED_FIXTURE_DIR" ] || exit 2
    touch "$CLAUDE_CONFIG_DIR/signed-out"
fi
exit "$result"
"#).unwrap();
    std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o700)).unwrap();
    let cli = fixture("fake-harness/claude-fixture.js");
    let d = Daemon::start(&[
        ("OVERSEER_CLAUDE_PATH", wrapper.to_str().unwrap()),
        ("OVERSEER_TEST_SYSTEM_HOME", sys.to_str().unwrap()),
        ("EXPECTED_FIXTURE_DIR", sys.join(".claude").to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "STATUS_FIXTURE,EXPECTED_FIXTURE_DIR"),
        ("STATUS_FIXTURE", &cli),
    ]);
    let status = || d.call("profile.status", json!({"id": "system-claude"}));
    assert_eq!(status()["logged_in"], true);
    assert!(sys.join(".claude/signed-out").exists());
    assert_eq!(status()["logged_in"], false);
}

/// Claude Code manages Console credentials. A billed profile needs a deliberate selection.
#[test]
fn claude_console_is_manual_only_and_hides_subscription_identity() {
    let cli = fixture("fake-harness/claude-fixture.js");
    let daemon = Daemon::start(&[
        ("OVERSEER_CLAUDE_PATH", &cli),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_AUTH_MODE,FIXTURE_MODE"),
        ("FIXTURE_MODE", "prose"),
        ("CLAUDE_FIXTURE_AUTH_MODE", "api-key"),
    ]);
    let created = daemon.call("account.create", json!({"provider":"anthropic","name":"Console"}));
    let id = &created["account"]["id"];
    let regular = daemon.call("profile.login_command", json!({"id":id}));
    let console = daemon.call("profile.login_command", json!({"id":id, "console":true}));
    assert_eq!(regular["args"], json!(["auth", "login"]));
    assert_eq!(console["args"], json!(["auth", "login", "--console"]));
    assert_eq!(console["env"], regular["env"]);
    assert!(console["env"]["CLAUDE_CONFIG_DIR"].is_string());
    assert!(console["env"].get("ANTHROPIC_API_KEY").is_none());

    let status = daemon.call("profile.status", json!({"id":id}));
    assert_eq!(status["logged_in"], true);
    assert_eq!(status["method"], "api-key");
    assert_eq!(status["manual_only"], true);
    assert!(status["identity"].is_null());
    let profile = daemon.call("profile.list", json!({}));
    let account = &profile.as_array().unwrap().iter().find(|row| row["id"] == *id).unwrap()["account"];
    assert!(account["email"].is_null());
    assert!(account["plan"].is_null());

    let files = tmp();
    let repo = repo(&files.path().join("repo"));
    let mut request = json!({"harness":"claude", "prompt":"read the sample", "repo":repo});
    assert!(daemon.try_call("task.create", request.clone()).unwrap_err().contains("separate billing"));
    request["profile_id"] = id.clone();
    request["manual_billing"] = json!(false);
    assert!(daemon.try_call("task.create", request.clone()).unwrap_err().contains("separate billing"));
    request["manual_billing"] = json!(true);
    request["started_by"] = json!("overseer");
    assert!(daemon.try_call("task.create", request.clone()).unwrap_err().contains("separate billing"));
    assert!(daemon.runs().is_empty());

    request.as_object_mut().unwrap().remove("started_by");
    let started = daemon.call("task.create", request);
    assert_eq!(started["run"]["profile_id"], *id);
    assert_eq!(daemon.wait_done(&run_id(&started), 15)["status"], "completed");
    let watch = json!({"run_id":run_id(&started), "source":"watch", "text":"check again"});
    assert!(daemon.try_call("run.queue", watch).unwrap_err().contains("separate billing"));
    assert_eq!(daemon.runs().len(), 1);
}

#[test]
fn claude_automatic_start_refuses_unreadable_billing() {
    let files = tmp();
    let config = files.path().join(".claude");
    std::fs::create_dir_all(&config).unwrap();
    let cli = fixture("fake-harness/claude-fixture.js");
    let daemon = Daemon::start(&[
        ("OVERSEER_CLAUDE_PATH", &cli),
        ("OVERSEER_TEST_SYSTEM_HOME", files.path().to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_AUTH_MODE"),
        ("CLAUDE_FIXTURE_AUTH_MODE", "api-key"),
    ]);
    let status = daemon.call("profile.status", json!({"id":"system-claude"}));
    assert_eq!(status["manual_only"], true);
    // A broken status read must not turn the previous API session into a subscription.
    std::fs::write(config.join("fixture-account.json"), "{").unwrap();
    let repo = repo(&files.path().join("repo"));
    let request = json!({"harness":"claude", "prompt":"read the sample", "repo":repo});
    let error = daemon.try_call("task.create", request).unwrap_err();
    assert!(error.contains("Could not verify a Claude subscription"));
    assert!(daemon.runs().is_empty());
}
