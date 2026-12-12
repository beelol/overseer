//! The `gemini` harness (docs/rfcs/gemini-harness.md) against the real daemon and the real
//! bridge (`overseerd gemini-bridge`). Gemini CLI is SYNTHETIC here: fixtures/gemini-acp/fake-gemini.js
//! speaks the agent side of ACP with no model, and a prompt is a script it acts out. No Google
//! account is used and no paid turn is made.

mod common;

use common::*;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

struct G {
    d: Daemon,
    _r: tempfile::TempDir,
    repo: PathBuf,
    profile: String,
    /// The account's own GEMINI_CLI_HOME.
    home: PathBuf,
}

fn fixture() -> PathBuf {
    repo_root().join("fixtures/gemini-acp/fake-gemini.js")
}

fn gemini(extra: &[(&str, &str)]) -> G {
    let path = fixture();
    let mut env = vec![("OVERSEER_GEMINI_PATH", path.to_str().unwrap())];
    env.extend_from_slice(extra);
    let d = Daemon::start(&env);
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    let created = d.call("account.create", json!({"provider": "google", "name": "Work Gemini"}));
    let profile = created["account"]["id"].as_str().unwrap().to_string();
    let home = PathBuf::from(created["account"]["home"].as_str().unwrap()).join("gemini");
    G { d, _r: r, repo, profile, home }
}

impl G {
    /// What the owner's sign-in in Gemini CLI leaves in the account's folder (no real credential).
    fn sign_in(&self) {
        let dir = self.home.join(".gemini");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("settings.json"), r#"{"security":{"auth":{"selectedType":"oauth-personal"}}}"#).unwrap();
        std::fs::write(dir.join("oauth_creds.json"), r#"{"fixture":"not a credential"}"#).unwrap();
        std::fs::write(dir.join("google_accounts.json"), r#"{"active":"anabelle@work.example","old":[]}"#).unwrap();
    }

    fn start(&self, prompt: &str, mode: Option<&str>) -> Value {
        let mut p = json!({"repo": self.repo, "harness": "gemini", "profile_id": self.profile, "prompt": prompt, "title": prompt});
        if let Some(m) = mode {
            p["permission_mode"] = json!(m);
        }
        let created = self.d.call("task.create", p);
        assert_eq!(created["launch_error"], Value::Null, "{created}");
        created
    }

    fn asked(&self, run: &str) -> Value {
        let r = self.d.wait_status(run, |s| s != "starting" && s != "running" && s != "queued", 20);
        assert_eq!(r["status"], "waiting_for_user", "{}", r["exit_reason"]);
        r["attention"].clone()
    }

    fn answer(&self, run: &str, request: &Value, allow: bool, always: bool) {
        self.d.call("run.permission", json!({"run_id": run, "request_id": request["request_id"], "allow": allow, "always": always}));
    }

    fn done(&self, run: &str) -> Value {
        self.d.wait_done(run, 30)
    }

    fn kinds(&self, run: &str, kind: &str) -> Vec<Value> {
        self.d.events(run).into_iter().filter(|e| e["kind"] == kind).map(|e| e["payload"].clone()).collect()
    }

    fn replies(&self, run: &str) -> Vec<String> {
        self.kinds(run, "output").iter().filter(|p| p["role"] == "assistant").map(|p| p["text"].as_str().unwrap().to_string()).collect()
    }

    fn notes(&self, run: &str) -> Vec<String> {
        self.kinds(run, "output").iter().filter(|p| p["role"] == "system").map(|p| p["text"].as_str().unwrap().to_string()).collect()
    }

    /// Every message the synthetic Gemini received, and each process's argv and environment.
    fn received(&self) -> Vec<Value> {
        std::fs::read_to_string(self.home.join(".gemini/fixture-requests.jsonl")).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect()
    }
}

fn argv_of(received: &[Value]) -> Vec<Vec<String>> {
    received.iter().filter(|r| r.get("argv").is_some()).map(|r| r["argv"].as_array().unwrap().iter().map(|a| a.as_str().unwrap().to_string()).collect()).collect()
}

#[test]
fn gemini_launches_in_the_account_s_own_folder_and_streams_a_reply() {
    let g = gemini(&[]);
    g.sign_in();
    let status = g.d.call("profile.status", json!({"id": g.profile}));
    assert_eq!((status["logged_in"].clone(), status["method"].as_str()), (json!(true), Some("oauth-personal")));
    let accounts = g.d.call("account.list", json!({}));
    let mine = accounts["accounts"].as_array().unwrap().iter().find(|a| a["id"] == g.profile.as_str()).unwrap();
    assert_eq!((mine["provider"].as_str(), mine["harnesses"].clone()), (Some("google"), json!(["gemini"])));
    assert!(!mine.to_string().contains("anabelle@work.example"), "the full address is never stored or sent");

    let c = g.start("say hello from gemini", None);
    let run = run_id(&c);
    assert_eq!(g.done(&run)["status"], "completed");
    assert_eq!(g.replies(&run), ["hello from gemini"]);
    let r = g.d.run(&run);
    assert_eq!((r["harness"].as_str(), r["profile_id"].as_str()), (Some("gemini"), Some(g.profile.as_str())));
    assert!(r["native_id"].as_str().unwrap().starts_with("fx-"));
    let usage = g.kinds(&run, "usage");
    assert_eq!(usage[0]["tokens"]["total"], 120);
    assert_eq!(usage[0]["model"], "gemini-fixture-pro");

    let received = g.received();
    let argv = argv_of(&received);
    assert_eq!(argv[0], ["--acp", "--approval-mode", "auto_edit"], "Overseer's default, Auto, runs as Accept edits, through ACP");
    let env = &received[0]["env"];
    assert_eq!(env["GEMINI_FORCE_FILE_STORAGE"], "true");
    assert!(env["CLOUDSDK_CONFIG"].as_str().unwrap().starts_with(g.home.parent().unwrap().to_str().unwrap()));
    assert!(env["HOME_GEMINI"].as_str().unwrap().starts_with(g.home.to_str().unwrap()), "the account's own GEMINI_CLI_HOME, never ~/.gemini");
    let init = received.iter().find(|m| m["method"] == "initialize").unwrap();
    assert_eq!(init["params"]["clientCapabilities"], json!({"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false}));
    let set = received.iter().find(|m| m["method"] == "session/set_mode").unwrap();
    assert_eq!(set["params"]["modeId"], "autoEdit");
}

#[test]
fn every_permission_and_question_waits_for_the_owner() {
    let g = gemini(&[]);
    g.sign_in();
    // Ask first: the edit asks before anything is written; Allow lets it through.
    let c = g.start("write asked.txt hello; bash echo ran; say done", Some("manual"));
    let (run, ws) = (run_id(&c), ws_path(&g.d, &c));
    let ask = g.asked(&run);
    assert_eq!((ask["kind"].as_str(), ask["tool"].as_str()), (Some("permission"), Some("edit")));
    assert!(ask["input"]["path"].as_str().unwrap().ends_with("/asked.txt"));
    assert!(ask["input"]["diff"].as_str().unwrap().contains("+hello"));
    assert_eq!(ask["always"]["label"], "Allow for this session");
    assert!(!ws.join("asked.txt").exists(), "nothing is written before the answer");
    g.answer(&run, &ask, true, false);
    let again = g.asked(&run);
    assert_eq!(again["tool"], "command: echo ran");
    assert!(ws.join("asked.txt").exists());
    // Deny: the command is refused and the turn goes on.
    g.answer(&run, &again, false, false);
    assert_eq!(g.done(&run)["status"], "completed");
    assert_eq!(g.replies(&run), ["done"]);
    assert_eq!(g.kinds(&run, "file_activity")[0]["paths"], json!(["asked.txt"]));
    let results = g.kinds(&run, "tool_result");
    assert!(results.iter().any(|t| t["is_error"] == true && t["output"].as_str().unwrap_or("").contains("canceled by the user")));
    let answers: Vec<Value> = g.received().into_iter().filter(|m| m.get("result").is_some_and(|r| r.get("outcome").is_some())).map(|m| m["result"]["outcome"].clone()).collect();
    assert_eq!(answers, [json!({"outcome": "selected", "optionId": "proceed_once"}), json!({"outcome": "selected", "optionId": "cancel"})]);

    // A question (Gemini's ask_user) is a Needs you item the owner answers.
    let c = g.start("ask Shall I delete the cache?", Some("manual"));
    let run = run_id(&c);
    let q = g.asked(&run);
    assert_eq!(q["tool"], "other: Shall I delete the cache?");
    assert!(q.get("always").is_none_or(Value::is_null), "a question offers no Always");
    let shown = g.d.wait_status(&run, |s| s == "waiting_for_user", 5);
    assert_eq!(shown["attention"]["kind"], "permission");
    g.answer(&run, &q, true, false);
    assert_eq!(g.done(&run)["status"], "completed");
    assert_eq!(g.replies(&run), ["answer: yes"]);

    // Allow for this session: the next command in the same session does not ask again.
    let c = g.start("bash echo one; bash echo two; say done", Some("manual"));
    let run = run_id(&c);
    let ask = g.asked(&run);
    g.answer(&run, &ask, true, true);
    assert_eq!(g.done(&run)["status"], "completed");
    assert_eq!(g.kinds(&run, "permission").iter().filter(|p| p.get("auto_allowed").is_none()).count(), 1);
}

#[test]
fn modes_map_to_gemini_s_and_auto_runs_as_accept_edits() {
    let g = gemini(&[]);
    g.sign_in();
    // Accept edits: the edit is made without asking; the command asks.
    let c = g.start("write accepted.txt hi; bash echo x; say done", Some("acceptEdits"));
    let (run, ws) = (run_id(&c), ws_path(&g.d, &c));
    let ask = g.asked(&run);
    assert_eq!(ask["tool"], "command: echo x");
    assert!(ws.join("accepted.txt").exists());
    g.answer(&run, &ask, true, false);
    assert_eq!(g.done(&run)["status"], "completed");

    // Auto: Gemini has none, so it runs as Accept edits (stricter) and says so; the daemon does
    // not answer the command for the owner either.
    let c = g.start("write auto.txt hi; bash echo y; say done", Some("auto"));
    let (run, ws) = (run_id(&c), ws_path(&g.d, &c));
    let ask = g.asked(&run);
    assert_eq!(ask["tool"], "command: echo y", "a command still asks in Auto on Gemini");
    assert!(ws.join("auto.txt").exists());
    g.answer(&run, &ask, true, false);
    assert_eq!(g.done(&run)["status"], "completed");
    assert!(g.notes(&run).iter().any(|n| n.contains("Gemini has no Auto mode")));

    // Plan: nothing is changed and nothing is asked.
    let c = g.start("write plan.txt nope; say planned", Some("plan"));
    let (run, ws) = (run_id(&c), ws_path(&g.d, &c));
    assert_eq!(g.done(&run)["status"], "completed");
    assert!(!ws.join("plan.txt").exists());
    assert!(g.kinds(&run, "permission").is_empty());

    let argv = argv_of(&g.received());
    let modes: Vec<&str> = argv.iter().map(|a| a[a.iter().position(|x| x == "--approval-mode").unwrap() + 1].as_str()).collect();
    assert_eq!(modes, ["auto_edit", "auto_edit", "plan"]);
    let set: Vec<String> = g.received().iter().filter(|m| m["method"] == "session/set_mode").map(|m| m["params"]["modeId"].as_str().unwrap().to_string()).collect();
    assert_eq!(set, ["autoEdit", "autoEdit", "plan"]);
    assert!(!g.received().iter().any(|m| m.to_string().contains("yolo") && m.get("argv").is_some()), "never yolo");

    // Bypass is refused before anything starts, from any source.
    let refused = g.d.try_call("task.create", json!({"repo": g.repo, "harness": "gemini", "profile_id": g.profile, "prompt": "say x", "permission_mode": "bypassPermissions"}));
    assert!(refused.is_err() || refused.as_ref().unwrap()["launch_error"].as_str().is_some_and(|e| e.contains("does not take permission mode")), "{refused:?}");
    let refused = g.d.try_call("task.create", json!({"repo": g.repo, "harness": "gemini", "profile_id": g.profile, "prompt": "say x", "extra_args": ["--yolo"]}));
    assert!(refused.is_err() || refused.as_ref().unwrap()["launch_error"].as_str().is_some_and(|e| e.contains("not allowed")), "{refused:?}");
    // A Gemini task names a Gemini account: there is no desktop login to follow.
    let no_account = g.d.try_call("task.create", json!({"repo": g.repo, "harness": "gemini", "prompt": "say x"}));
    assert!(no_account.unwrap_err().contains("choose a Gemini account"));
}

/// AC-339 with AC-328: a Gemini task with no mode named starts in Overseer's default, Auto, which
/// Gemini runs as Accept edits (the edit is made, the command asks), never in Gemini's own Ask
/// first; its next turn stays there; and a default the owner changed is the one it starts in.
#[test]
fn a_gemini_task_with_no_mode_starts_in_overseer_s_default() {
    let g = gemini(&[]);
    g.sign_in();
    let c = g.start("write default.txt hi; bash echo z; say done", None);
    let (run, ws) = (run_id(&c), ws_path(&g.d, &c));
    let ask = g.asked(&run);
    assert_eq!(ask["tool"], "command: echo z", "the edit did not ask: Auto runs as Accept edits");
    assert!(ws.join("default.txt").exists(), "the edit was made without asking");
    g.answer(&run, &ask, true, false);
    assert_eq!(g.done(&run)["status"], "completed");
    assert!(g.notes(&run).iter().any(|n| n.contains("Gemini has no Auto mode")), "{:?}", g.notes(&run));
    // The next turn keeps the mode it started in.
    g.d.call("run.follow_up", json!({"run_id": run, "prompt": "write again.txt hi; say again"}));
    g.d.wait_status(&run, |s| s == "completed" && ws.join("again.txt").exists(), 20);
    assert!(g.kinds(&run, "permission").iter().all(|p| p["tool"] != "edit"), "a later turn never asked before an edit");
    // The owner's default, changed to Ask first in the Overseer chat's select, is the one a new
    // Gemini task starts in.
    g.d.call("permission.task_mode", json!({"mode": "manual"}));
    let c = g.start("write asked.txt hi; say done", None);
    let run2 = run_id(&c);
    let ask2 = g.asked(&run2);
    assert_eq!(ask2["tool"], "edit", "in Ask first the edit asks");
    g.answer(&run2, &ask2, false, false);
    g.done(&run2);
    let argv = argv_of(&g.received());
    let modes: Vec<&str> = argv.iter().map(|a| a[a.iter().position(|x| x == "--approval-mode").unwrap() + 1].as_str()).collect();
    assert_eq!(modes, ["auto_edit", "auto_edit", "default"], "never Gemini's own default for a task that named no mode");
    let set: Vec<String> = g.received().iter().filter(|m| m["method"] == "session/set_mode").map(|m| m["params"]["modeId"].as_str().unwrap().to_string()).collect();
    assert_eq!(set, ["autoEdit", "autoEdit", "default"]);
}

#[test]
fn a_folder_gemini_does_not_trust_asks_first_instead_of_failing() {
    let g = gemini(&[]);
    g.sign_in();
    std::fs::write(g.home.join(".gemini/fixture-untrusted"), "").unwrap();
    // Gemini keeps the folder in its default mode, so it asks Overseer about the edit; Accept
    // edits is the owner's standing answer for edits, and a command still reaches the owner.
    let c = g.start("write t.txt hi; bash echo z; say done", Some("acceptEdits"));
    let (run, ws) = (run_id(&c), ws_path(&g.d, &c));
    let ask = g.asked(&run);
    assert_eq!(ask["tool"], "command: echo z");
    assert!(ws.join("t.txt").exists());
    let edit = g.kinds(&run, "permission").into_iter().find(|p| p["tool"] == "edit").expect("Gemini asked about the edit");
    assert_eq!(edit["auto_allowed"], "Accept edits mode");
    g.answer(&run, &ask, true, false);
    assert_eq!(g.done(&run)["status"], "completed");
    assert!(g.notes(&run).iter().any(|n| n.contains("asks Overseer before every edit and command")), "{:?}", g.notes(&run));
    let set: Vec<String> = g.received().iter().filter(|m| m["method"] == "session/set_mode").map(|m| m["params"]["modeId"].as_str().unwrap().to_string()).collect();
    assert_eq!(set, ["autoEdit", "default"]);
}

#[test]
fn interrupt_resume_and_a_follow_up_in_the_same_session() {
    let g = gemini(&[]);
    g.sign_in();
    let c = g.start("sleep 30; say never", Some("manual"));
    let run = run_id(&c);
    g.d.wait_status(&run, |s| s == "running", 20);
    let until = Instant::now() + Duration::from_secs(20);
    while !g.received().iter().any(|m| m["method"] == "session/prompt") {
        assert!(Instant::now() < until, "the prompt never reached Gemini");
        std::thread::sleep(Duration::from_millis(50));
    }
    let at = Instant::now();
    g.d.call("run.interrupt", json!({"run_id": run}));
    let r = g.done(&run);
    assert_eq!(r["status"], "interrupted", "{r}");
    assert!(at.elapsed() < Duration::from_secs(8), "long before the 30 s step would end ({:?})", at.elapsed());
    assert!(g.received().iter().any(|m| m["method"] == "session/cancel"), "the turn was cancelled through ACP first");
    assert!(g.replies(&run).is_empty());

    // A follow-up continues the same session through session/load; the replayed history is not
    // output again, and the mode of the follow-up applies.
    let c = g.start("write first.txt one; say done", Some("acceptEdits"));
    let (run, ws) = (run_id(&c), ws_path(&g.d, &c));
    assert_eq!(g.done(&run)["status"], "completed");
    let session = g.d.run(&run)["native_id"].as_str().unwrap().to_string();
    g.d.call("run.follow_up", json!({"run_id": run, "prompt": "recall; write second.txt two", "permission_mode": "manual"}));
    let ask = g.asked(&run);
    assert_eq!(ask["tool"], "edit");
    g.answer(&run, &ask, true, false);
    assert_eq!(g.done(&run)["status"], "completed");
    assert_eq!(g.d.run(&run)["native_id"], session.as_str());
    assert_eq!(g.replies(&run), ["done", "earlier: write first.txt one; say done"], "the continued session knows what it did before, and nothing replayed is shown");
    assert!(ws.join("second.txt").exists());
    let received = g.received();
    let loads: Vec<&Value> = received.iter().filter(|m| m["method"] == "session/load").collect();
    assert_eq!(loads.len(), 1);
    assert_eq!(loads[0]["params"]["sessionId"], session.as_str());
    assert_eq!(received.iter().filter(|m| m["method"] == "session/new").count(), 2, "no new session for the follow-up");
}

#[test]
fn a_usage_limit_and_a_missing_sign_in_are_said() {
    let g = gemini(&[]);
    // Not signed in: Gemini answers auth_required, and the run says what to do.
    let status = g.d.call("profile.status", json!({"id": g.profile}));
    assert_eq!(status["logged_in"], false);
    let c = g.start("say hi", None);
    let run = run_id(&c);
    let r = g.done(&run);
    assert_eq!(r["status"], "failed");
    let errors = g.kinds(&run, "error");
    assert!(errors.iter().any(|e| e["class"] == "auth"), "{errors:?}");
    assert!(g.notes(&run).iter().any(|n| n.contains("Gemini is not signed in for this account")));
    let ended = g.kinds(&run, "status").into_iter().find(|s| s["status"] == "failed").unwrap();
    assert_eq!(ended["need"], "sign_in");

    // The account's quota: a usage limit, not a crash.
    g.sign_in();
    let c = g.start("say first; limit", None);
    let run = run_id(&c);
    assert_eq!(g.done(&run)["status"], "failed");
    let errors = g.kinds(&run, "error");
    assert!(errors.iter().any(|e| e["class"] == "quota" && e["message"].as_str().unwrap().contains("RESOURCE_EXHAUSTED")), "{errors:?}");
    assert_eq!(g.replies(&run), ["first"], "what was said before the limit is kept");

    // A plain 429 is a rate limit.
    let c = g.start("ratelimit", None);
    let run = run_id(&c);
    g.done(&run);
    assert!(g.kinds(&run, "error").iter().any(|e| e["class"] == "rate_limit"));

    // Signing out removes only Gemini's own sign-in files from the account's folder.
    g.d.call("profile.logout", json!({"id": g.profile}));
    assert_eq!(g.d.call("profile.status", json!({"id": g.profile}))["logged_in"], false);
    assert!(g.home.join(".gemini/settings.json").exists());
    let login = g.d.call("profile.login_command", json!({"id": g.profile}));
    assert_eq!(login["args"], json!([]));
    assert_eq!(login["env"]["GEMINI_CLI_HOME"].as_str().map(Path::new), Some(g.home.as_path()));
}

#[test]
fn gemini_is_listed_with_its_capabilities_and_in_the_mods_harnesses() {
    let g = gemini(&[]);
    let list = g.d.call("harness.list", json!({}));
    let gem = list.as_array().unwrap().iter().find(|h| h["harness"] == "gemini").expect("gemini is a harness");
    assert_eq!(gem["installed"], true);
    assert_eq!(gem["version"], "0.71.1");
    assert!(gem["capabilities"]["approvals"].as_str().unwrap().contains("session/request_permission"));
    assert!(gem["capabilities"]["permission_mode"].as_str().unwrap().contains("never yolo"));
    // Installed or not, Gemini is not a provider the owner can add an account for.
    let providers = g.d.call("account.list", json!({}))["providers"].clone();
    assert!(!providers.to_string().to_lowercase().contains("gemini"), "{providers}");
    assert!(providers.as_array().unwrap().iter().all(|p| p["id"] != "google"), "{providers}");
}

/// AC-277, AC-279 on Gemini CLI (the ACP shapes of `fake-gemini.js`, from Gemini CLI 0.71's
/// packages/cli/src/acp): an account with no sign-in (ACP `auth_required`) plays one
/// `agent_sign_in_required` and never failed; after signing in, an edit that asks in Ask-first
/// mode plays one `agent_permission_required` and, once allowed, one completion.
#[test]
fn gemini_missing_sign_in_and_permission_play_their_own_lines() {
    let keys = ["agent_started", "agent_complete", "agent_permission_required", "agent_reply_required",
        "agent_sign_in_required", "agent_cannot_continue", "agent_failed", "agent_stopped_unexpectedly",
        "agents_need_attention", "swarm_initiated", "swarm_complete", "swarm_needs_attention"];
    let sink = tmp();
    let audio = sink.path().join("audio.log");
    let g = gemini(&[("OVERSEER_TEST_AUDIO_LOG", audio.to_str().unwrap()), ("OVERSEER_AUDIO_NEED_WINDOW_MS", "300")]);
    let pack = tempfile::Builder::new().prefix("ovs-pack").tempdir_in("/tmp").unwrap();
    std::fs::create_dir_all(pack.path().join("audio")).unwrap();
    let lines: Vec<String> = keys.iter().map(|k| format!("\"{k}\": \"audio/{k}.wav\"")).collect();
    std::fs::write(pack.path().join("audio-pack.json"),
        format!("{{\"schema\": 1, \"id\": \"synthetic\", \"label\": \"Synthetic pack\", \"lines\": {{{}}}}}", lines.join(","))).unwrap();
    for k in keys { std::fs::write(pack.path().join(format!("audio/{k}.wav")), b"RIFFsynthetic").unwrap(); }
    assert_eq!(g.d.call("audio.pack.select", json!({"source": "folder", "path": pack.path()}))["valid"], true);
    assert_eq!(g.d.call("audio.set", json!({"enabled": true}))["enabled"], true);
    let heard = || std::fs::read_to_string(&audio).unwrap_or_default().lines().map(str::to_string).collect::<Vec<_>>();
    let count = |lines: &[String], key: &str| lines.iter().filter(|l| *l == &format!("folder:{key}")).count();
    let settle = |key: &str| {
        let deadline = Instant::now() + Duration::from_secs(5);
        while count(&heard(), key) == 0 && Instant::now() < deadline { std::thread::sleep(Duration::from_millis(25)); }
        std::thread::sleep(Duration::from_millis(1000));
        heard()
    };

    let run = run_id(&g.start("say hi", None));
    assert_eq!(g.done(&run)["status"], "failed");
    let lines = settle("agent_sign_in_required");
    assert_eq!(count(&lines, "agent_sign_in_required"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_failed"), 0, "a missing sign-in is the owner's sign-in: {lines:?}");
    assert_eq!(count(&lines, "agent_permission_required"), 0, "{lines:?}");

    g.sign_in();
    let run = run_id(&g.start("write asked.txt hello; say done", Some("manual")));
    let ask = g.asked(&run);
    let lines = settle("agent_permission_required");
    assert_eq!(count(&lines, "agent_permission_required"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_reply_required"), 0, "{lines:?}");
    g.answer(&run, &ask, true, false);
    assert_eq!(g.done(&run)["status"], "completed");
    let lines = settle("agent_complete");
    assert_eq!(count(&lines, "agent_complete"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_sign_in_required"), 1, "the sign-in is not said again: {lines:?}");
    assert_eq!(count(&lines, "agent_permission_required"), 1, "{lines:?}");
}
