//! One Codex app server per account: every agent on an account is a thread in
//! that account's one `codex app-server`; another account gets its own process; the server runs
//! only while an agent uses it. Real daemon, the SYNTHETIC app-server fixture
//! (fixtures/fake-harness/codex-app-fixture.js, `--listen unix://` as Codex serves it), no model.
mod common;
use common::*;
use serde_json::{json, Value};
use std::path::Path;
use std::time::{Duration, Instant};

fn fixture(name: &str) -> String { repo_root().join("fixtures/fake-harness").join(name).display().to_string() }

fn until(what: &str, secs: u64, mut ok: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(secs);
    while !ok() {
        assert!(Instant::now() < end, "never {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// The fixture's servers: (pid, account) for each start and each stop.
fn servers(trace: &Path) -> (Vec<(i64, String)>, Vec<(i64, String)>) {
    let text = std::fs::read_to_string(trace).unwrap_or_default();
    let parse = |prefix: &str| text.lines().filter_map(|l| l.strip_prefix(prefix)).filter_map(|rest| {
        let (pid, who) = rest.split_once(':')?;
        Some((pid.parse().ok()?, who.to_string()))
    }).collect::<Vec<_>>();
    (parse("server_started:"), parse("server_stopped:"))
}

/// Servers running now, by account.
fn running(trace: &Path) -> Vec<String> {
    let (started, _) = servers(trace);
    let mut alive: Vec<String> = started.into_iter().filter(|(pid, _)| pid_alive(*pid)).map(|(_, who)| who).collect();
    alive.sort();
    alive
}

fn account(d: &Daemon, name: &str) -> String {
    d.call("profile.create", json!({"name": name, "harness": "codex"}))["id"].as_str().unwrap().to_string()
}

fn agent(d: &Daemon, repo: &Path, profile: &str, title: &str) -> (String, Value) {
    // "codex" is the same harness as "codex-app": Codex runs only on its app server.
    let created = d.call("task.create", json!({"repo": repo, "harness": "codex", "profile_id": profile,
        "prompt": "touch approved.txt", "title": title, "approval_policy": "untrusted", "workspace_mode": "worktree"}));
    let run = run_id(&created);
    d.wait_status(&run, |s| s == "waiting_for_user", 30);
    (run, created)
}

fn synthetic_host(home: &Path, dir: &Path, after_bind: &str) -> std::process::Command {
    std::fs::create_dir_all(dir).unwrap();
    let script = format!(r#"import socket, sys
s = socket.socket(socket.AF_UNIX)
path = sys.argv[-1].split("unix://", 1)[1]
s.bind(path)
{after_bind}"#);
    let spec = json!({
        "program": "/usr/bin/python3",
        "args": ["-I", "-S", "-c", script, dir],
        "env": {"HOME": home}
    });
    std::fs::write(dir.join("spec.json"), spec.to_string()).unwrap();
    let mut command = std::process::Command::new(BIN);
    command.arg("codex-host").arg(dir);
    command.env_clear().env("OVERSEER_HOME", home).env("HOME", home);
    command
}

#[test]
fn a_bound_socket_without_a_listener_never_makes_the_host_ready() {
    let home = tmp();
    let dir = home.path().join("codex-hosts/test");
    // Simulate a server that dies between bind() and listen(), leaving the socket path behind.
    let output = synthetic_host(home.path(), &dir, "sys.exit(27)").output().unwrap();
    let error = String::from_utf8_lossy(&output.stderr);
    assert!(output.stdout.is_empty(), "the host announced a dead socket");
    assert!(!output.status.success());
    assert!(error.contains("27") && error.contains("before listening"), "{error}");
}

#[test]
fn a_crashed_server_preserves_the_replacement_socket() {
    use std::io::BufRead;
    use std::os::fd::AsRawFd;
    use std::os::unix::net::UnixListener;
    use std::process::Stdio;

    let home = tmp();
    let dir = home.path().join("codex-hosts/test");
    let server = r#"import pathlib, time
folder = pathlib.Path(sys.argv[1])
(folder / "app-path").write_text(path)
s.listen()
end = time.monotonic() + 30
while not (folder / "exit").exists() and time.monotonic() < end:
    time.sleep(0.01)
sys.exit(29)"#;
    let mut command = synthetic_host(home.path(), &dir, server);
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut host = command.spawn().unwrap();
    let mut ready = String::new();
    std::io::BufReader::new(host.stdout.take().unwrap()).read_line(&mut ready).unwrap();
    assert_eq!(ready.trim(), "ready");

    // A replacement owns the startup lock while this host learns that its child has exited.
    let lock = std::fs::File::create(dir.join("start.lock")).unwrap();
    assert_eq!(unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX) }, 0);
    std::fs::write(dir.join("exit"), "").unwrap();
    until("host records the exit", 10, || dir.join("codex-exit").exists());
    let app = std::fs::read_to_string(dir.join("app-path")).unwrap();
    std::fs::remove_file(&app).unwrap();
    let _replacement = UnixListener::bind(&app).unwrap();
    drop(host.stdin.take());
    until("host exits without waiting for the replacement", 10, || host.try_wait().unwrap().is_some());
    drop(lock);
    assert_eq!(host.wait().unwrap().code(), Some(1));
    assert_eq!(std::fs::read_to_string(dir.join("codex-exit")).unwrap(), "29");
    assert!(Path::new(&app).exists(), "the exiting host unlinked the replacement");
}

#[test]
fn agents_on_one_account_share_one_server_and_another_account_gets_its_own() {
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    let trace = r.path().join("codex-trace.txt");
    let mut d = Daemon::start(&[("OVERSEER_CODEX_PATH", &fixture("codex-app-fixture.js")),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_TRACE_FILE"),
        ("FIXTURE_TRACE_FILE", trace.to_str().unwrap())]);
    let a = account(&d, "Account A");
    let b = account(&d, "Account B");
    // Nothing runs before the first agent.
    std::thread::sleep(Duration::from_millis(300));
    assert!(running(&trace).is_empty(), "a server started before any agent: {:?}", servers(&trace));

    let (one, one_task) = agent(&d, &repo, &a, "one");
    // Mark the published JSON with harmless whitespace to detect a joining agent rewriting it.
    let hosts = d.home.path().join("codex-hosts");
    let spec = std::fs::read_dir(&hosts).unwrap().next().unwrap().unwrap().path().join("spec.json");
    let mut published = std::fs::read(&spec).unwrap();
    published.push(b'\n');
    std::fs::write(&spec, &published).unwrap();
    let (two, two_task) = agent(&d, &repo, &a, "two");
    assert!(std::fs::read(&spec).unwrap() == published, "a second lease rewrote the host's spec");
    let (three, _) = agent(&d, &repo, &b, "three");
    let (started, _) = servers(&trace);
    let on = |who: &str| started.iter().filter(|(_, w)| w.as_str() == who).count();
    assert_eq!(on(&a), 1, "two agents on one account share its one server: {started:?}");
    assert_eq!(on(&b), 1, "another account has its own server: {started:?}");
    assert_eq!(running(&trace), { let mut v = vec![a.clone(), b.clone()]; v.sort(); v });
    // The hosts live in this daemon's own data folder, never another instance's.
    assert_eq!(std::fs::read_dir(d.home.path().join("codex-hosts")).unwrap().filter(|e| e.as_ref().unwrap().path().is_dir()).count(), 2);

    // Each agent is its own thread, and each sees only its own approval.
    let threads: Vec<Value> = [&one, &two, &three].iter().map(|r| d.run(r)["native_id"].clone()).collect();
    assert!(threads.iter().all(Value::is_string), "{threads:?}");
    assert_ne!(threads[0], threads[1], "one thread per agent on the shared server");
    let request = |run: &str| d.run(run)["attention"]["request_id"].as_str().unwrap().to_string();
    let (r1, r2) = (request(&one), request(&two));
    for (run, other) in [(&one, &threads[1]), (&two, &threads[0])] {
        let text = d.events(run).iter().map(|e| e["payload"].to_string()).collect::<String>();
        assert!(!text.contains(other.as_str().unwrap()), "{run} got another agent's thread {other}");
    }

    // An approval goes to its own agent's thread: allowing one leaves the other waiting.
    d.call("run.permission", json!({"run_id": one, "request_id": r1, "allow": true}));
    assert_eq!(d.wait_done(&one, 30)["status"], "completed");
    assert!(ws_path(&d, &one_task).join("approved.txt").exists());
    assert!(!ws_path(&d, &two_task).join("approved.txt").exists(), "the other agent's command never ran");
    assert_eq!(d.run(&two)["status"], "waiting_for_user");
    assert_eq!(request(&two), r2);
    assert_eq!(running(&trace).iter().filter(|w| **w == a).count(), 1, "the account's server goes on for the other agent");

    // Stopping one agent leaves the others running; the last one gone stops its server.
    d.call("run.interrupt", json!({"run_id": two}));
    assert_eq!(d.wait_done(&two, 30)["status"], "interrupted");
    until("account A's server stops after its last agent", 30, || !running(&trace).contains(&a));
    assert_eq!(d.run(&three)["status"], "waiting_for_user", "another account's agent is untouched");
    assert_eq!(running(&trace), vec![b.clone()]);
    d.call("run.interrupt", json!({"run_id": three}));
    assert_eq!(d.wait_done(&three, 30)["status"], "interrupted");
    until("no server is left after the last agent", 30, || running(&trace).is_empty());
    d.shutdown();
}

#[test]
fn a_follow_up_starts_the_server_again_and_resumes_the_same_thread() {
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    let trace = r.path().join("codex-trace.txt");
    let mut d = Daemon::start(&[("OVERSEER_CODEX_PATH", &fixture("codex-app-fixture.js")),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_TRACE_FILE,FIXTURE_MODE"),
        ("FIXTURE_MODE", "metadata-usage"),
        ("FIXTURE_TRACE_FILE", trace.to_str().unwrap())]);
    let a = account(&d, "Account A");
    let run = run_id(&d.call("task.create", json!({"repo": repo, "harness": "codex-app", "profile_id": a, "prompt": "first"})));
    assert_eq!(d.wait_done(&run, 30)["status"], "completed");
    let thread = d.run(&run)["native_id"].clone();
    until("the server stops when its only agent's turn is done", 30, || running(&trace).is_empty());
    d.call("run.follow_up", json!({"run_id": run, "prompt": "second"}));
    until("the follow-up completes", 30, || d.call("run.turns", json!({"run_id": run})).as_array().unwrap().len() == 2
        && d.run(&run)["status"] == "completed");
    assert_eq!(d.run(&run)["native_id"], thread, "the same thread, resumed on the account's server");
    let (started, _) = servers(&trace);
    assert_eq!(started.len(), 2, "one server per turn when nothing else holds it: {started:?}");
    until("nothing runs after the last turn", 30, || running(&trace).is_empty());
    d.shutdown();
}

/// "Codex settings" off (the built-in mod): Codex's app server has no switch that skips its user
/// layer, so the agent's server runs on a Codex home in Overseer's data that links only the
/// account's login and sessions. The account's own config.toml and AGENTS.md never reach it.
#[test]
fn codex_settings_off_runs_the_server_on_a_home_with_only_the_login_and_sessions() {
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    let trace = r.path().join("codex-trace.txt");
    let mut d = Daemon::start(&[("OVERSEER_CODEX_PATH", &fixture("codex-app-fixture.js")),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_TRACE_FILE,FIXTURE_MODE"),
        ("FIXTURE_MODE", "metadata-usage"),
        ("FIXTURE_TRACE_FILE", trace.to_str().unwrap())]);
    let a = account(&d, "Account A");
    let homes = || std::fs::read_to_string(&trace).unwrap_or_default().lines()
        .filter_map(|l| l.strip_prefix("server_home:")).filter_map(|rest| rest.split_once(':').map(|(_, h)| h.to_string()))
        .collect::<Vec<_>>();
    let turn = |prompt: &str| {
        let run = run_id(&d.call("task.create", json!({"repo": repo, "harness": "codex", "profile_id": a, "prompt": prompt})));
        assert_eq!(d.wait_done(&run, 30)["status"], "completed");
        until("the server stops after the turn", 30, || running(&trace).is_empty());
    };

    turn("settings on");
    let account_home = std::path::PathBuf::from(&homes()[0]);
    assert!(account_home.ends_with("codex"), "settings on: the account's own home {account_home:?}");
    std::fs::write(account_home.join("config.toml"), "model = \"from-your-settings\"\n").unwrap();
    std::fs::write(account_home.join("AGENTS.md"), "your instructions\n").unwrap();
    std::fs::write(account_home.join("auth.json"), "{}").unwrap();

    let list = d.call("mods.list", json!({}));
    let codex = list["builtin"].as_array().unwrap().iter().find(|m| m["id"] == "codex-settings").unwrap().clone();
    d.call("mods.bind", json!({"expected_revision": list["revision"], "binding": {"id": "builtin-codex-settings-all-agents",
        "mod_id": "codex-settings", "version": "1", "fingerprint": codex["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": false}}));
    turn("settings off");
    let off = std::path::PathBuf::from(&homes()[1]);
    assert!(off.starts_with(d.home.path().join("codex-settings-off")), "settings off: Overseer's own home {off:?}");
    let mut names: Vec<String> = std::fs::read_dir(&off).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    assert_eq!(names, ["auth.json", "sessions"], "only the login and the sessions");
    assert_eq!(std::fs::read_link(off.join("auth.json")).unwrap(), account_home.join("auth.json"));
    assert_eq!(std::fs::read_link(off.join("sessions")).unwrap(), account_home.join("sessions"));
    assert!(!off.join("config.toml").exists() && !off.join("AGENTS.md").exists());
    assert_eq!(std::fs::read_to_string(account_home.join("config.toml")).unwrap(), "model = \"from-your-settings\"\n", "the account's own files are untouched");
    // Overseer's own home starts empty: its server runs with Codex's plugins off, so Codex never
    // syncs its curated plugin repository into it (a git fetch at server startup).
    let args = std::fs::read_to_string(&trace).unwrap().lines().filter_map(|l| l.strip_prefix("server_args:"))
        .filter_map(|rest| rest.split_once(':').map(|(_, a)| serde_json::from_str::<Vec<String>>(a).unwrap())).collect::<Vec<_>>();
    let plugins_off = |a: &Vec<String>| a.windows(2).any(|w| w[0] == "-c" && w[1] == "features.plugins=false");
    assert!(!plugins_off(&args[0]), "settings on: Codex as the user has it {:?}", args[0]);
    assert!(plugins_off(&args[1]), "settings off: plugins off {:?}", args[1]);
    d.shutdown();
}

/// Stop on a Codex turn that is still working ends that turn at once as stopped: the run sends
/// `turn/interrupt` on its own connection to the account's server, which ends the turn
/// "interrupted". The account fixture's turn takes 15 s (FIXTURE_CODEX_DELAY_MS), as in the
/// packaged endings scenario, so a turn that only ended on its own would read "completed".
#[test]
fn stop_ends_a_running_codex_turn_as_interrupted() {
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    let system = r.path().join("system");
    let next = r.path().join("next-login");
    std::fs::create_dir_all(&system).unwrap();
    std::fs::write(&next, "desk:pro").unwrap();
    let cli = fixture("account-cli.js");
    let login = std::process::Command::new(&cli).arg("login").env("OVERSEER_TEST_SYSTEM_HOME", &system)
        .env("FIXTURE_LOGIN_ACCOUNT_FILE", &next).output().unwrap();
    assert!(login.status.success(), "{login:?}");
    let mut d = Daemon::start(&[("OVERSEER_CODEX_PATH", cli.as_str()),
        ("OVERSEER_TEST_SYSTEM_HOME", system.to_str().unwrap()), ("FIXTURE_LOGIN_ACCOUNT_FILE", next.to_str().unwrap()),
        ("FIXTURE_CODEX_DELAY_MS", "15000"),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "OVERSEER_TEST_SYSTEM_HOME,FIXTURE_LOGIN_ACCOUNT_FILE,FIXTURE_CODEX_DELAY_MS")]);
    let run = run_id(&d.call("task.create", json!({"repo": repo, "harness": "codex", "profile_id": "system-codex",
        "prompt": "Write a long list.", "title": "Codex stopped"})));
    d.wait_status(&run, |s| s == "running", 30);
    // The turn is under way once the fixture has written its session log for the thread.
    let sessions = system.join(".codex/sessions");
    until("the Codex turn starts", 30, || walk(&sessions).iter().any(|f| f.file_name().unwrap().to_string_lossy().starts_with("rollout-fixture-")));
    let asked = Instant::now();
    d.call("run.interrupt", json!({"run_id": run}));
    let done = d.wait_done(&run, 30);
    assert_eq!(done["status"], "interrupted", "{done}");
    assert!(asked.elapsed() < Duration::from_secs(10), "the turn ended on its own after {:?}", asked.elapsed());
    d.shutdown();
}

fn walk(dir: &Path) -> Vec<std::path::PathBuf> {
    let Ok(entries) = std::fs::read_dir(dir) else { return vec![] };
    entries.flatten().flat_map(|e| if e.path().is_dir() { walk(&e.path()) } else { vec![e.path()] }).collect()
}

/// The secret words in `text`, in order (`secret-<agent>-p<n>`).
fn secrets_in(text: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut rest = text;
    while let Some(at) = rest.find("secret-") {
        let tail = &rest[at..];
        let end = tail.find(|c: char| !(c.is_ascii_alphanumeric() || c == '-')).unwrap_or(tail.len());
        let word = tail[..end].trim_end_matches('-');
        if word.len() > "secret-".len() { words.push(word.to_string()); }
        rest = &tail[end.max(1)..];
    }
    words
}

/// Agents that share one account's app server never share a conversation.
/// Account A runs four agents started back to back and, once those are done, two fresh ones;
/// account B runs two. Each prompt carries its agent's own secret word. Every one of the first
/// six gets two follow-ups, sent to all of them at once: the second after both accounts' servers
/// stopped, so a new server resumes each thread from Codex's rollout. The fixture
/// (`FIXTURE_MODE=conversation`) keeps each thread's prompts in its rollout under
/// `CODEX_HOME/sessions`, answers a turn with the prompts its own thread has seen, refuses a thread
/// the connection did not start or resume, and announces a sub-agent of every turn's thread to
/// every connection on the server.
#[test]
fn agents_sharing_an_accounts_server_never_share_a_conversation() {
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    let trace = r.path().join("codex-trace.txt");
    let mut d = Daemon::start(&[("OVERSEER_CODEX_PATH", &fixture("codex-app-fixture.js")),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_TRACE_FILE,FIXTURE_MODE"),
        ("FIXTURE_MODE", "conversation"),
        ("FIXTURE_TRACE_FILE", trace.to_str().unwrap())]);
    let a = account(&d, "Account A");
    let b = account(&d, "Account B");
    let secret = |agent: &str, n: usize| format!("secret-{agent}-p{n}");
    let prompt = |agent: &str, n: usize| format!("Keep this word to yourself: {}.", secret(agent, n));
    let start = |profile: &str, agent: &str| run_id(&d.call("task.create", json!({"repo": repo, "harness": "codex",
        "profile_id": profile, "prompt": prompt(agent, 1), "title": format!("agent {agent}")})));
    // The agent's replies, in order: the fixture answers each turn with "seen: [its thread's prompts]".
    let replies = |run: &str| d.events(run).iter()
        .filter(|e| e["kind"] == "output" && e["payload"]["role"] == "assistant")
        .filter_map(|e| e["payload"]["text"].as_str().filter(|t| t.starts_with("seen: ")).map(str::to_string))
        .collect::<Vec<_>>();
    let finished = |name: &str, run: &str, turns: usize| {
        let end = Instant::now() + Duration::from_secs(60);
        loop {
            let status = d.run(run)["status"].as_str().unwrap_or_default().to_string();
            if replies(run).len() == turns && status == "completed" { return; }
            if ["failed", "interrupted", "cancelled"].contains(&status.as_str()) || Instant::now() > end {
                let errors: Vec<String> = d.events(run).iter().filter(|e| e["kind"] == "error" || e["kind"] == "daemon_error"
                    || (e["kind"] == "status" && e["payload"]["status"] == "failed")).map(|e| e["payload"].to_string()).collect();
                panic!("agent {name} did not finish turn {turns}: status {status}, replies {:?}, errors {errors:?}", replies(run));
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    };
    let follow_up = |name: &str, run: &str, n: usize| {
        d.call("run.follow_up", json!({"run_id": run, "prompt": prompt(name, n)}));
    };

    // Four agents on account A back to back, two on account B.
    let mut agents: Vec<(String, String)> = Vec::new();
    for name in ["a1", "a2", "a3", "a4"] { agents.push((name.to_string(), start(&a, name))); }
    for name in ["b1", "b2"] { agents.push((name.to_string(), start(&b, name))); }
    for (name, run) in &agents { finished(name, run, 1); }

    // The first follow-ups, interleaved across both accounts while their servers run.
    for i in [0, 4, 1, 5, 2, 3] { follow_up(&agents[i].0, &agents[i].1, 2); }
    for (name, run) in &agents { finished(name, run, 2); }

    // Every agent is done: both servers stop. The second follow-ups start them again, and each
    // agent's thread is resumed from its rollout.
    until("both accounts' servers stop", 30, || running(&trace).is_empty());
    let started_before = servers(&trace).0;
    for i in [5, 3, 4, 2, 1, 0] { follow_up(&agents[i].0, &agents[i].1, 3); }
    for (name, run) in &agents { finished(name, run, 3); }
    let started_after = servers(&trace).0;
    for who in [&a, &b] {
        let count = |list: &[(i64, String)]| list.iter().filter(|(_, w)| w == who).count();
        assert!(count(&started_after) > count(&started_before), "{who}'s server started again for the second follow-ups: {started_after:?}");
    }

    // Two fresh agents on account A, after the first four are done.
    for name in ["a5", "a6"] { agents.push((name.to_string(), start(&a, name))); }
    for (name, run) in &agents[6..] { finished(name, run, 1); }

    // Each reply sees exactly its own agent's prompts so far, in order; the first only its first.
    let mut threads = Vec::new();
    for (name, run) in &agents {
        let turns = if name == "a5" || name == "a6" { 1 } else { 3 };
        let got = replies(run);
        assert_eq!(got.len(), turns, "agent {name}'s replies: {got:?}");
        for (k, reply) in got.iter().enumerate() {
            let want: Vec<String> = (1..=k + 1).map(|n| secret(name, n)).collect();
            assert_eq!(secrets_in(reply), want, "agent {name}'s reply {} sees exactly its own prompts so far, in order: {reply}", k + 1);
        }
        let all = serde_json::to_string(&d.events(run)).unwrap();
        let foreign: Vec<String> = secrets_in(&all).into_iter().filter(|w| !w.starts_with(&format!("secret-{name}-"))).collect();
        assert!(foreign.is_empty(), "agent {name}'s events hold another agent's words: {foreign:?}");
        threads.push(d.run(run)["native_id"].as_str().unwrap_or_default().to_string());
    }
    let mut distinct = threads.clone();
    distinct.sort();
    distinct.dedup();
    assert_eq!(distinct.len(), agents.len(), "every agent has its own thread: {threads:?}");
    assert!(threads.iter().all(|t| !t.is_empty()), "{threads:?}");

    // Every turn/start Codex received named the thread of the agent whose word it carried.
    let text = std::fs::read_to_string(&trace).unwrap();
    let starts: Vec<Value> = text.lines().filter_map(|l| l.strip_prefix("turn_start:")).map(|j| serde_json::from_str(j).unwrap()).collect();
    assert_eq!(starts.len(), 6 * 3 + 2, "one turn/start per prompt");
    for t in &starts {
        let words = secrets_in(t["text"].as_str().unwrap());
        assert_eq!(words.len(), 1, "a turn's text carries only its own agent's word: {words:?}");
        let owner = words[0].split('-').nth(1).unwrap();
        let at = agents.iter().position(|(n, _)| n == owner).unwrap();
        assert_eq!(t["thread"].as_str().unwrap(), threads[at], "the turn for {} went to thread {}, not agent {owner}'s own", words[0], t["thread"]);
    }

    // Codex announces each turn's sub-agent to every connection on the server; none of another
    // agent's threads, root or sub-agent, reaches an agent's events, and a sub-agent's own run
    // (if any) is filed under the agent whose thread made it.
    let subagents: Vec<(String, String)> = text.lines().filter_map(|l| l.strip_prefix("subagent:"))
        .map(|j| { let v: Value = serde_json::from_str(j).unwrap(); (v["parent"].as_str().unwrap().to_string(), v["child"].as_str().unwrap().to_string()) })
        .collect();
    assert_eq!(subagents.len(), starts.len(), "a sub-agent per turn");
    for (i, (name, run)) in agents.iter().enumerate() {
        let all = serde_json::to_string(&d.events(run)).unwrap();
        for (j, other) in threads.iter().enumerate() {
            assert!(i == j || !all.contains(other.as_str()), "agent {name}'s events name agent {}'s thread {other}", agents[j].0);
        }
        for (parent, child) in &subagents {
            assert!(parent == &threads[i] || !all.contains(child.as_str()), "agent {name}'s events carry sub-agent {child} of another agent's thread {parent}");
        }
    }
    for run in d.runs() {
        let Some(child) = run["native_id"].as_str() else { continue };
        if let Some((parent, _)) = subagents.iter().find(|(_, c)| c == child) {
            let owner = threads.iter().position(|t| t == parent).unwrap();
            assert_eq!(run["parent_run_id"].as_str(), Some(agents[owner].1.as_str()), "sub-agent {child} of {parent} is filed under agent {}", agents[owner].0);
        }
    }
    d.shutdown();
}

/// Codex reports one turn's token usage more than once. The pinned 0.165 core sends its current
/// token snapshot on every usage or rate-limit update (codex-rs/core/src/session/mod.rs 5340-5347
/// and 5374-5380, session/turn.rs 1830 and 3437), and the app server forwards each one as
/// `thread/tokenUsage/updated` with the turn's id (app-server/src/bespoke_event_handling.rs
/// 1041-1043 and 1642-1663). The live run (gpt-6-luna) delivered each agent's first
/// two turns twice, with the same `turnId` and counts, and Overseer recorded 15 usage events for 9
/// turns. Each turn's usage is now recorded once, from the typed `turnId` and the running `total`.
#[test]
fn a_turns_token_usage_reported_twice_is_recorded_once() {
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    let mut d = Daemon::start(&[("OVERSEER_CODEX_PATH", &fixture("codex-app-fixture.js")),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE,FIXTURE_TOKEN_USAGE_REPEAT"),
        ("FIXTURE_MODE", "conversation"), ("FIXTURE_TOKEN_USAGE_REPEAT", "2")]);
    let a = account(&d, "Account A");
    let run = run_id(&d.call("task.create", json!({"repo": repo, "harness": "codex", "profile_id": a,
        "prompt": "Keep this word to yourself: secret-u1-p1."})));
    let replies = || d.events(&run).iter().filter(|e| e["kind"] == "output" && e["payload"]["role"] == "assistant"
        && e["payload"]["text"].as_str().is_some_and(|t| t.starts_with("seen: "))).count();
    until("the first turn", 30, || replies() == 1 && d.run(&run)["status"] == "completed");
    d.call("run.follow_up", json!({"run_id": run, "prompt": "Keep this word to yourself: secret-u1-p2."}));
    until("the second turn", 30, || replies() == 2 && d.run(&run)["status"] == "completed");
    let usage: Vec<Value> = d.events(&run).into_iter().filter(|e| e["kind"] == "usage" && e["payload"]["last"].is_object())
        .map(|e| e["payload"].clone()).collect();
    assert_eq!(usage.len(), 2, "one usage record per turn, though Codex reported each turn twice: {usage:?}");
    assert_ne!(usage[0]["turnId"], usage[1]["turnId"], "{usage:?}");
    let tokens: u64 = usage.iter().map(|u| u["last"]["totalTokens"].as_u64().unwrap()).sum();
    assert_eq!(tokens, 2 * 13777, "each turn's tokens counted once");
    d.shutdown();
}
