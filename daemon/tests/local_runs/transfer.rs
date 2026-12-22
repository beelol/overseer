// All models are fixtures. Codex is a local replay process.
use super::*;

fn setup() -> Local {
    let l = local();
    l.d.call(
        "client.preferences.set",
        json!({"manual": {
            "account": "local-ollama", "harness": "opencode-serve",
            "model": "ollama/qwen3-coder:30b-64k"
        }}),
    );
    let sent = l.d.call(
        "overseer.send",
        json!({"surface":"ctl", "text":"Check local readiness; say ready;"}),
    );
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let state = l.d.call("overseer.session", json!({}));
        if state["run_status"] == "completed" {
            assert_eq!(state["run_id"], sent["run_id"]);
            break;
        }
        assert_ne!(state["run_status"], "failed", "local Overseer failed");
        assert!(Instant::now() < deadline, "local Overseer did not finish");
        std::thread::sleep(Duration::from_millis(50));
    }
    l.d.call("overseer.level", json!({"level":"auto"}));
    l.d.call("auto.mode.set", json!({"enabled":true}));
    l
}

fn replay_agent(l: &Local) -> String {
    write_whole(
        &l.w.file("replay.jsonl"),
        "{\"type\":\"turn.started\"}\n{\"type\":\"turn.completed\",\"usage\":{}}\n",
    );
    let run = run_id(&l.d.call(
        "task.create",
        json!({
            "repo":l.repo, "harness":"codex", "title":"Review", "prompt":"Review the totals"
        }),
    ));
    assert_eq!(l.done(&run)["status"], "completed");
    run
}

#[test]
fn nonlocal_messages_need_owner_approval_even_in_auto() {
    let l = setup();
    let agent = replay_agent(&l);
    let propose = || {
        l.d.call(
            "overseer.propose",
            json!({"source":"ctl","actions":[{
                "action":"message", "text":"Verify the total", "agent":agent,
                "class":"steer", "local_delivery":{"outside":false}
            }]}),
        )
    };
    let first = propose();
    assert_eq!(
        first["state"], "open",
        "no automatic send or timed settlement"
    );
    let cards = l.d.call("overseer.session", json!({}));
    assert!(cards["proposals"][0]["lines"][0]
        .as_str()
        .unwrap()
        .contains("outside Local models"));
    l.d.call(
        "overseer.answer",
        json!({"id":first["proposal"], "yes":false}),
    );
    assert_eq!(l.kinds(&agent, "turn_started").len(), 1);
    let second = propose();
    let result = l.d.call(
        "overseer.answer",
        json!({"id":second["proposal"], "yes":true}),
    );
    assert_eq!(l.done(&agent)["status"], "completed", "{result}");
    assert_eq!(l.kinds(&agent, "turn_started").len(), 2, "{result}");
}

#[test]
fn approval_is_bound_to_the_reviewed_recipient() {
    let l = setup();
    let agent = replay_agent(&l);
    let ask = l.d.call(
        "overseer.propose",
        json!({"source":"ctl","actions":[
            {"action":"report","agent":agent},
            {"action":"redirect","agent":agent,"text":"Summarize the stages"},
            {"action":"share","to":agent,"what":"note","text":"Private sample"}
        ]}),
    );
    assert_eq!(ask["state"], "open");
    let cards = l.d.call("overseer.session", json!({}));
    let lines = cards["proposals"][0]["lines"].as_array().unwrap();
    assert_eq!(lines.len(), 3);
    assert!(lines
        .iter()
        .all(|line| line.as_str().unwrap().contains("outside Local models")));
    let db = rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite")).unwrap();
    db.execute("UPDATE runs SET model='changed' WHERE id=?1", [&agent])
        .unwrap();
    let result =
        l.d.call("overseer.answer", json!({"id":ask["proposal"], "yes":true}));
    assert!(
        result["result"]
            .as_str()
            .unwrap()
            .contains("destination changed"),
        "{result}"
    );
    assert_eq!(l.kinds(&agent, "turn_started").len(), 1);
}

#[test]
fn local_watcher_ignores_auto_and_keeps_its_tools_out_of_the_project() {
    let l = setup();
    let subject = run_id(&l.start("say ready", None));
    assert_eq!(l.done(&subject)["status"], "completed");
    let watch = l.d.call(
        "watch.start",
        json!({"subject":subject, "brief":"Check the total; say checked;", "by":"owner"}),
    );
    assert_eq!(watch["profile_id"], "local-ollama");
    assert_eq!(watch["harness"], "opencode-serve");
    assert_eq!(watch["model"], "ollama/qwen3-coder:30b-64k");
    let watcher = wake(&l, &subject);
    let done = l.done(&watcher);
    assert_eq!(done["profile_id"], "local-ollama");
    assert_eq!(done["status"], "completed", "{}", done["exit_reason"]);
    assert!(!l
        .d
        .home
        .path()
        .join("overseer/watch")
        .join(watch["id"].as_str().unwrap())
        .join("opencode.json")
        .exists());
}

fn wake(l: &Local, subject: &str) -> String {
    l.d.call(
        "run.follow_up",
        json!({"run_id":subject, "prompt":"say done"}),
    );
    assert_eq!(l.done(subject)["status"], "completed");
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if let Some(id) = l
            .kinds(subject, "watch_wake")
            .first()
            .and_then(|v| v["watcher"].as_str())
        {
            return id.to_owned();
        }
        assert!(Instant::now() < deadline, "watcher did not wake");
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[test]
fn handing_a_watcher_to_local_never_writes_a_project_config() {
    let l = setup();
    let subject = replay_agent(&l);
    let watch = l.d.call(
        "watch.start",
        json!({
            "subject":subject,"brief":"Check totals; say checked;", "harness":"codex", "by":"owner"
        }),
    );
    let watcher = wake(&l, &subject);
    assert_eq!(l.done(&watcher)["status"], "completed");
    let moved =
        l.d.call("run.handoff", json!({"run_id":watcher,"to":"local"}));
    let successor = moved["successor"]["id"].as_str().unwrap();
    assert_eq!(moved["successor"]["harness"], "opencode-serve");
    assert!(
        !l.d.home
            .path()
            .join("overseer/watch")
            .join(watch["id"].as_str().unwrap())
            .join("opencode.json")
            .exists(),
        "local tools must stay in memory"
    );
    let role = l.d.call("agent.digest", json!({"run_id":successor}));
    assert_eq!(role["digest"]["role"], "watcher");
}
