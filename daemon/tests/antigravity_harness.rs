//! The `antigravity` harness (docs/harnesses/antigravity-terms.md) against the real daemon. `agy`
//! here is a script that prints what agy 1.5.21 printed, recorded in
//! fixtures/transcripts/antigravity; no Google account is used and no paid turn is made.

mod common;

use common::*;
use serde_json::{json, Value};
use std::path::PathBuf;

struct A {
    d: Daemon,
    r: tempfile::TempDir,
    repo: PathBuf,
}

fn antigravity() -> A {
    let r = tmp();
    let fixtures = repo_root().join("fixtures/transcripts/antigravity");
    let (agy, at) = (r.path().join("agy"), r.path().display().to_string());
    std::fs::write(&agy, format!(r##"#!/bin/sh
f="{f}"
case "$1" in
  --version) echo 1.5.21; exit 0 ;;
  models) if [ "$HOME" != "{home}" ] && [ ! -e "$HOME/signed-in" ]; then cat "$f/models-signed-out.stderr.txt" >&2; exit 1; fi
    if [ -e "{at}/signed-out" ]; then cat "$f/models-signed-out.stderr.txt" >&2; exit 1; fi; cat "$f/models.stdout.txt"; exit 0 ;;
esac
printf '%s\n' "$HOME" >> "{at}/homes"
for a in "$@"; do printf '%s\n' "$a" >> "{at}/args"; done
# A refused command: the recorded write's lines up to its step, as the shell step agy names
# run_command, then the recorded end of a turn whose command agy refused. (That turn's own step
# lines were not kept.) "two" has a second command, with one refusal listed.
command() {{ sed -n "$1" "$f/tool-write.jsonl" | sed -e 's#"write_file"#"run_command"#g' -e 's#"Path":"{{{{CWD}}}}"#"CommandLine":"git rev-parse HEAD"#' -e "s#\"step_index\":2#\"step_index\":$2#"; }}
case "$*" in
  *"run two"*) command 1,5p 2; command 4,5p 3; cat "$f/command-refused.jsonl"; exit 0 ;;
  *"run one"*) command 1,5p 2; sed -n 's/^ "stderr": "\(.*\)\\n"$/\1/p' "$f/command-refused.meta.json" >&2; sleep 1; cat "$f/command-refused.jsonl"; exit 0 ;;
  *"on a refused account"*) sed -n 's/^ "stderr": "\(.*\)\\n"$/\1/p' "$f/account-refused.meta.json" | sed 's/\\n/\
/g' >&2; cat "$f/account-refused.jsonl"; exit 1 ;;
  *"say a warning"*) echo "warning: something else" >&2; cat "$f/reply.jsonl"; exit 0 ;;
esac
case "$*" in *--conversation*) cat "$f/resume.jsonl" ;; *) cat "$f/tool-write.jsonl" ;; esac
"##, f = fixtures.display(), home = std::env::var("HOME").unwrap())).unwrap();
    std::fs::set_permissions(&agy, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let d = Daemon::start(&[("OVERSEER_ANTIGRAVITY_PATH", agy.to_str().unwrap())]);
    let repo = repo(&r.path().join("repo"));
    A { d, r, repo }
}

impl A {
    fn replies(&self, run: &str) -> Vec<String> {
        self.d.events(run).iter().filter(|e| e["kind"] == "output" && e["payload"]["role"] == "assistant")
            .map(|e| e["payload"]["text"].as_str().unwrap().trim().to_string()).collect()
    }
}

#[test]
fn the_account_shows_agys_own_sign_in() {
    let a = antigravity();
    let status = || a.d.call("profile.status", json!({"id": "system-antigravity"}));
    assert_eq!(status()["logged_in"], true);
    std::fs::write(a.r.path().join("signed-out"), "").unwrap();
    assert_eq!(status()["logged_in"], false);
    let login = a.d.call("profile.login_command", json!({"id": "system-antigravity"}));
    assert_eq!(login["args"], json!(["acp", "--login"]));
}

#[test]
fn a_task_runs_in_accept_edits_shows_each_message_once_and_resumes_its_conversation() {
    let a = antigravity();
    let created = a.d.call("task.create", json!({"repo": a.repo, "harness": "antigravity", "profile_id": "system-antigravity",
        "prompt": "make hello.txt", "title": "hello", "model": "gemini-4-hydrogen-low"}));
    assert_eq!(created["launch_error"], Value::Null, "{created}");
    let run = run_id(&created);
    assert_eq!(a.d.wait_done(&run, 30)["status"], "completed");
    assert_eq!(a.replies(&run), ["Created [hello.txt](file://{{CWD}}) containing `hi`."], "streamed, and repeated at the end: shown once");
    let args = std::fs::read_to_string(a.r.path().join("args")).unwrap();
    assert!(args.contains("--mode\naccept-edits\n--sandbox\n--settings\n"), "Auto, the default, runs its commands in agy's sandbox: {args}");
    assert!(!args.contains("--dangerously-skip-permissions"));
    let settings: Value = args.lines().find(|l| l.starts_with('{')).map(|l| serde_json::from_str(l).unwrap()).unwrap();
    let real = |p: PathBuf| format!("write_file({})", std::fs::canonicalize(p).unwrap().display());
    assert_eq!(settings["permissions"]["allow"], json!([real(ws_path(&a.d, &created)), real(a.repo.join(".git"))]), "the run's worktree and its repository's Git data, nothing wider");

    a.d.call("run.follow_up", json!({"run_id": run, "prompt": "which word?"}));
    let until = std::time::Instant::now() + std::time::Duration::from_secs(30);
    while a.replies(&run).len() < 2 && std::time::Instant::now() < until {
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    assert_eq!(a.replies(&run)[1], "ready");
    let args = std::fs::read_to_string(a.r.path().join("args")).unwrap();
    assert!(args.contains("--conversation\n{{CONVERSATION}}\n"), "{args}");
}

#[test]
fn a_refused_command_shows_as_refused_and_the_turn_says_so() {
    let a = antigravity();
    let run = |prompt: &str| {
        let created = a.d.call("task.create", json!({"repo": a.repo, "harness": "antigravity", "profile_id": "system-antigravity", "prompt": prompt, "title": prompt}));
        assert_eq!(created["launch_error"], Value::Null, "{created}");
        let run = run_id(&created);
        let ended = a.d.wait_done(&run, 30);
        (ended, a.d.events(&run))
    };
    let of = |events: &[Value], kind: &str| events.iter().filter(|e| e["kind"] == kind).map(|e| e["payload"].clone()).collect::<Vec<_>>();

    let (ended, events) = run("run one command");
    assert_eq!((ended["status"].as_str(), ended["exit_reason"].as_str()), (Some("failed"), Some("Antigravity refused a command")), "never a completed agent");
    let step = of(&events, "tool_result").pop().unwrap();
    assert_eq!((step["status"].as_str(), step["is_error"].as_bool()), (Some("declined"), Some(false)), "{step}");
    let tool = of(&events, "tool").pop().unwrap();
    assert_eq!((tool["name"].as_str(), tool["id"].clone()), (Some("run_command"), step["id"].clone()));
    assert!(tool["summary"].as_str().unwrap().ends_with("[declined]"), "{tool}");
    let done = of(&events, "turn_done")[0].clone();
    assert_eq!((done["ok"].as_bool(), done["refused"].as_str()), (Some(false), Some("Antigravity refused a command")));
    let words: Vec<_> = of(&events, "output").into_iter().filter(|p| p["text"].as_str().unwrap().contains("--dangerously-skip-permissions")).collect();
    assert_eq!(words.iter().map(|p| p["role"].as_str().unwrap()).collect::<Vec<_>>(), ["system"], "agy's own words stay in the log, never in the chat");
    let told = of(&events, "output").into_iter().find(|p| p["declined_request"].is_string()).expect("told as other refusals are");
    assert!(told["owner_facing"] == true && told["text"].as_str().unwrap().starts_with("Antigravity refused a command"), "{told}");

    // Two commands, one refusal: agy does not say which, so neither is marked; the turn says it.
    let (ended, events) = run("run two commands");
    assert_eq!(ended["status"], "failed");
    assert!(of(&events, "tool_result").iter().all(|p| p["status"] != "declined"));
    assert_eq!(of(&events, "turn_done")[0]["refused"], "Antigravity refused a command");

    // Any other words on stderr still show.
    let (ended, events) = run("say a warning");
    assert_eq!(ended["status"], "completed");
    assert!(of(&events, "output").iter().any(|p| p["role"] == "stderr" && p["text"] == "warning: something else"));
}

#[test]
fn added_accounts_sign_in_run_and_sign_out_apart_from_each_other() {
    let a = antigravity();
    let add = |name: &str| a.d.call("account.create", json!({"provider": "antigravity", "name": name}))["account"]["id"].as_str().unwrap().to_string();
    let (work, home) = (add("Work"), add("Home"));
    let signed_in = |id: &str| a.d.call("profile.status", json!({"id": id}))["logged_in"].clone();
    let folder = |id: &str| PathBuf::from(a.d.call("profile.login_command", json!({"id": id}))["env"]["HOME"].as_str().unwrap());

    assert_ne!(folder(&work), folder(&home));
    assert_eq!((signed_in(&work), signed_in(&home), signed_in("system-antigravity")), (json!(false), json!(false), json!(true)));
    std::fs::write(folder(&work).join("signed-in"), "").unwrap();
    assert_eq!((signed_in(&work), signed_in(&home)), (json!(true), json!(false)), "one account's sign-in is its own");

    let created = a.d.call("task.create", json!({"repo": a.repo, "harness": "antigravity", "profile_id": work, "prompt": "make hello.txt", "title": "hello"}));
    assert_eq!(created["launch_error"], Value::Null, "{created}");
    assert_eq!(a.d.wait_done(&run_id(&created), 30)["status"], "completed");
    let homes = std::fs::read_to_string(a.r.path().join("homes")).unwrap();
    assert_eq!(homes.trim(), folder(&work).display().to_string(), "agy ran with that account's folder");

    // The keychain is the account's own: signing out deletes it, and removing the account all of it.
    let keychain = folder(&work).join("Library/Keychains/antigravity.keychain-db");
    assert_eq!(keychain.exists(), cfg!(target_os = "macos"));
    assert_eq!(a.d.call("profile.logout", json!({"id": work}))["exit"], 0);
    assert!(!keychain.exists());
    let gone = folder(&home);
    a.d.call("account.remove", json!({"id": home}));
    assert!(!gone.exists());
    assert_eq!(signed_in("system-antigravity"), true);
}

#[test]
fn an_account_google_refuses_is_said_plainly_with_no_verification_link() {
    let a = antigravity();
    let created = a.d.call("task.create", json!({"repo": a.repo, "harness": "antigravity", "profile_id": "system-antigravity", "prompt": "on a refused account", "title": "refused"}));
    let run = run_id(&created);
    let ended = a.d.wait_done(&run, 30);
    let said = "Google does not let this account use Antigravity. Choose another account.";
    assert_eq!(ended["status"], "failed");
    assert!(ended["exit_reason"].as_str().unwrap().ends_with(said), "{ended}");

    let events = a.d.events(&run);
    assert!(events.iter().any(|e| e["kind"] == "error" && e["payload"]["message"] == said), "{events:?}");
    let all = serde_json::to_string(&events).unwrap();
    assert!(!all.contains("{{LINK}}") && !all.to_lowercase().contains("verify your account"), "{all}");
}
