mod common;
use base64::{engine::general_purpose::STANDARD as B64,Engine};
use common::*;
use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::{fs,os::unix::fs::PermissionsExt,path::{Path,PathBuf},process::Command,time::{Duration,Instant}};

struct Lab { d:Daemon, _root:tempfile::TempDir, _repo:PathBuf, run:String, turn:String, cap:PathBuf, release:PathBuf }

fn daemon(opencode:&Path)->Daemon{
 let home=tempfile::Builder::new().prefix("ovs-transform-").tempdir_in("/private/tmp").unwrap();
 let env=vec![("OVERSEER_TEST_AUTO_DISABLED".into(),"1".into()),("OVERSEER_OPENCODE_PATH".into(),opencode.display().to_string()),("OVERSEER_CODEX_PATH".into(),"/nonexistent/harness-disabled-in-tests".into()),("OVERSEER_CLAUDE_PATH".into(),"/nonexistent/harness-disabled-in-tests".into()),("OVERSEER_SWARM_FIXTURE_API".into(),"1".into()),("OVERSEER_CONTINUITY_PROBES".into(),"off".into()),("OVERSEER_PUBLIC_STATUS".into(),"off".into())];
 let mut d=Daemon::new(home, env);d.spawn();d
}

fn install(d:&Daemon,source:&Path)->Value{
    let preview=d.call("mods.preview",json!({"source":source,"operation":"install"}));
    d.call("mods.install",json!({"preview_id":preview["id"],"fingerprint":preview["fingerprint"],"confirm":true}))["version"].clone()
}
fn source(root:&Path)->PathBuf{
 let source=root.join("source");fs::create_dir(&source).unwrap();let program=source.join("filter");
 let status=Command::new("cc").args(["-O2","-o"]).arg(&program).arg(repo_root().join("fixtures/mods/transform-filter.c")).status().unwrap();assert!(status.success());
 fs::set_permissions(&program,fs::Permissions::from_mode(0o700)).unwrap();let bytes=fs::read(&program).unwrap();let hash=format!("{:x}",Sha256::digest(&bytes));
 fs::write(source.join("mod.toml"),format!("schema_version=1\nid='less-tool-noise-fixture'\nname='Less tool noise fixture'\nversion='1'\nsummary='Synthetic result transformer'\nsource='fixture'\n[program]\nartifact='filter'\nsha256='{hash}'\nrecipe='stdin_filter_v1'\nsource='fixture-c-v1'\ndependencies=[]\npermission_profile='isolated_stdin_v1'\n")).unwrap();source
}
fn bind(d:&Daemon,version:&Value){let revision=d.call("mods.list",json!({}))["revision"].clone();d.call("mods.bind",json!({"expected_revision":revision,"binding":{"mod_id":version["id"],"version":version["version"],"fingerprint":version["fingerprint"],"scope":{"kind":"all_agents"},"enabled":true}}));}

impl Lab {
    fn new() -> Self {
        let root = tmp();
        let source = source(root.path());
        Self::from_source(root, source)
    }
    fn bundled() -> Self {
        let root = tmp();
        Self::from_source(root, PathBuf::from("bundled:less-tool-noise"))
    }
    fn from_source(root: tempfile::TempDir, source: PathBuf) -> Self {
        let repo = repo(&root.path().join("repo"));
        let release = root.path().join("release");
        let fixture = repo_root().join("fixtures/fake-harness/opencode-serve-fixture.js");
        let d = daemon(&fixture);
        let version = install(&d, &source);
        bind(&d, &version);
        let run=run_id(&d.call("task.create",json!({"repo":repo,"harness":"opencode","profile_id":"system-opencode","workspace_mode":"worktree","prompt":format!("until {}",release.display())})));
        let deadline = Instant::now() + Duration::from_secs(10);
        let (turn, cap) = loop {
            let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
            let row=db.query_row("SELECT turn_id,content FROM turn_mods WHERE run_id=?1 ORDER BY rowid DESC LIMIT 1",[&run],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).ok();
            if let Some((turn, content)) = row {
                let saved: Value = serde_json::from_str(&content).unwrap();
                if let Some(path) = saved["transform_private"]["capability_path"].as_str() {
                    let run_state = d.run(&run);
                    if run_state["status"] == "running" && run_state["process_generation"] == 1 {
                        break (turn, PathBuf::from(path));
                    }
                }
            }
            assert!(
                Instant::now() < deadline,
                "result hook was not configured; run={}; events={}",
                d.run(&run),
                serde_json::to_string(&d.events(&run)).unwrap()
            );
            std::thread::sleep(Duration::from_millis(25));
        };
        Self {
            d,
            _root: root,
            _repo: repo,
            run,
            turn,
            cap,
            release,
        }
    }
    fn token(&self) -> String {
        B64.encode(fs::read(&self.cap).unwrap())
    }
    fn input(
        &self,
        call: &str,
        tool: &str,
        command: Value,
        stdout: &[u8],
        stderr: &[u8],
        status: Option<i64>,
        completed: bool,
        interrupted: bool,
    ) -> Value {
        json!({"v":1,"run_id":self.run,"turn_id":self.turn,"call_id":call,"harness":"opencode","tool":tool,"command":command,"stdout_b64":B64.encode(stdout),"stderr_b64":B64.encode(stderr),"exit_status":status,"completed":completed,"interrupted":interrupted,"truncated":false})
    }
    fn apply(&self, input: Value) -> Value {
        self.d.call(
            "mods.transform",
            json!({"capability_b64":self.token(),"input":input}),
        )
    }
    fn original(&self, call: &str) -> Value {
        self.d.call("mods.original",json!({"capability_b64":self.token(),"run_id":self.run,"turn_id":self.turn,"harness":"opencode","call_id":call}))
    }
}
impl Drop for Lab {
    fn drop(&mut self) {
        let _ = fs::write(&self.release, b"go");
        let _ = self.d.wait_done(&self.run, 5);
    }
}
fn noisy()->Vec<u8>{let mut value=b"running tests\n".repeat(80);value.extend_from_slice("warning: keep this café λ warning\ntest result: ok. 120 passed; 0 failed; 3 skipped\n".as_bytes());value}

#[test]
fn qualified_transform_replaces_once_and_recovers_exact_original(){
 let lab=Lab::new();let raw=noisy();let input=lab.input("call-success","bash",json!({"command":"cargo test"}),&raw,b"",Some(0),true,false);let result=lab.apply(input.clone());
 assert_eq!(result["applied"],true,"{result}");let replacement=result["replacement"].as_str().unwrap();assert!(replacement.contains("warning: keep this café λ warning")&&replacement.contains("120 passed")&&replacement.len()<raw.len());assert!(!replacement.contains("running tests\nrunning tests"));
 let original=lab.original("call-success");assert_eq!(B64.decode(original["stdout_b64"].as_str().unwrap()).unwrap(),raw);assert_eq!(original["exit_status"],0);assert_eq!(original["raw_sha256"],format!("{:x}",Sha256::digest(&raw)));
 let replay=lab.apply(input);assert_eq!((replay["applied"].as_bool(),replay["bypass"].as_str()),(Some(false),Some("duplicate")));
 let mut forged=lab.token().into_bytes();forged[0]=if forged[0]==b'A'{b'B'}else{b'A'};assert!(lab.d.try_call("mods.original",json!({"capability_b64":String::from_utf8(forged).unwrap(),"run_id":lab.run,"turn_id":lab.turn,"harness":"opencode","call_id":"call-success"})).is_err());
}

#[test]
fn final_payload_size_includes_retrieval_header_and_unicode_bytes() {
    let lab = Lab::new();
    // Calibrate the actual private retrieval command/header, not a guessed path length.
    // Every call id below has the same byte length and SHA-256 always has 64 digits.
    let probe = lab.apply(lab.input("boundary-9", "bash", json!({}), &noisy(), b"", Some(0), true, false));
    assert_eq!(probe["applied"], true, "{probe}");
    let replacement = probe["replacement"].as_str().unwrap();
    let header_end = replacement.find('\n').unwrap() + 1;
    let body = &replacement[header_end..];
    assert!(body.contains("café λ"), "fixture must exercise multibyte protected facts");
    let final_bytes = replacement.len();
    assert!(final_bytes >= 160 && body.len() < final_bytes - 1);
    for (index, delta) in [0isize, -1, 1].into_iter().enumerate() {
        let call = format!("boundary-{index}");
        let target = final_bytes.checked_add_signed(delta).unwrap();
        // Keep the original protected-fact set: the filter adds its own summary line.
        let mut raw = "warning: keep this café λ warning\ntest result: ok. 120 passed; 0 failed; 3 skipped\n".as_bytes().to_vec();
        raw.resize(target, b'x');
        let response = lab.apply(lab.input(&call, "bash", json!({}), &raw, b"", Some(0), true, false));
        let db = rusqlite::Connection::open(lab.d.home.path().join("overseer.sqlite")).unwrap();
        let recorded: (String, Option<i64>, Option<i64>) = db.query_row(
            "SELECT disposition,transformed_bytes,retrieval_overhead_bytes FROM mod_raw_results WHERE turn_id=?1 AND call_id=?2",
            rusqlite::params![lab.turn,call], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?))).unwrap();
        if delta <= 0 {
            assert_eq!(response["applied"], false, "full replacement is not smaller at delta {delta}: {response}");
            assert_eq!(response["bypass"], "unsafe_or_larger");
            assert!(response.get("replacement").is_none());
            assert_ne!(recorded.0, "transformed");
            assert_eq!((recorded.1,recorded.2), (None,None), "bypass must not record an applied transformation");
        } else {
            assert_eq!(response["applied"], true, "{response}");
            let actual = response["replacement"].as_str().unwrap();
            assert_eq!(actual.len(), final_bytes);
            assert_eq!(&actual[actual.find('\n').unwrap()+1..], body);
            assert_eq!(recorded, ("transformed".into(),Some(final_bytes as i64),Some(header_end as i64)));
        }
        let original = lab.original(&call);
        assert_eq!(B64.decode(original["stdout_b64"].as_str().unwrap()).unwrap(), raw);
        assert_eq!(original["stderr_b64"], "");
        assert_eq!(original["exit_status"], 0);
        assert_eq!(original["raw_sha256"], format!("{:x}",Sha256::digest(&raw)));
    }
}

#[test]
fn bundled_rtk_compresses_supported_cargo_test_output_and_keeps_exact_evidence() {
    let lab = Lab::bundled();
    let mut raw = b"running 120 tests\n".to_vec();
    for n in 0..120 {
        raw.extend_from_slice(format!("test suite::case_{n:03} ... ok\n").as_bytes());
    }
    raw.extend_from_slice(b"TEST_SECRET=fixture-only-do-not-lose\n");
    raw.extend_from_slice(b"warning: retained compiler warning\ntest result: ok. 120 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.02s\n");
    let result = lab.apply(lab.input(
        "rtk-success",
        "bash",
        json!({"command":"cargo test"}),
        &raw,
        b"",
        Some(0),
        true,
        false,
    ));
    assert_eq!(result["applied"], true, "{result}");
    let replacement = result["replacement"].as_str().unwrap();
    assert!(replacement.len() < raw.len(), "replacement was not smaller");
    assert!(replacement.contains("warning: retained compiler warning"));
    assert!(replacement
        .contains("test result: ok. 120 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out"));
    assert!(!replacement.contains("test suite::case_001"));
    let original = lab.original("rtk-success");
    assert_eq!(
        B64.decode(original["stdout_b64"].as_str().unwrap())
            .unwrap(),
        raw
    );
    assert!(String::from_utf8(B64.decode(original["stdout_b64"].as_str().unwrap()).unwrap()).unwrap().contains("TEST_SECRET=fixture-only-do-not-lose"));

    let other = lab.apply(lab.input(
        "rtk-other",
        "bash",
        json!({"command":"git status"}),
        &noisy(),
        b"",
        Some(0),
        true,
        false,
    ));
    assert_eq!(
        (other["applied"].as_bool(), other["bypass"].as_str()),
        (Some(false), Some("unsupported_command"))
    );
    assert_eq!(
        B64.decode(lab.original("rtk-other")["stdout_b64"].as_str().unwrap())
            .unwrap(),
        noisy()
    );
}

#[test]
fn unsafe_inputs_and_filter_outputs_bypass_without_losing_raw_evidence() {
    let lab = Lab::new();
    let cases = [
        (
            "failed",
            lab.input(
                "failed",
                "bash",
                json!({}),
                &noisy(),
                b"diagnostic",
                Some(2),
                true,
                false,
            ),
            "failed_command",
        ),
        (
            "interrupted",
            lab.input(
                "interrupted",
                "bash",
                json!({}),
                &noisy(),
                b"",
                None,
                false,
                true,
            ),
            "incomplete",
        ),
        (
            "unknown",
            lab.input(
                "unknown",
                "read",
                json!({}),
                &noisy(),
                b"",
                Some(0),
                true,
                false,
            ),
            "unknown_tool",
        ),
        (
            "truncated",
            {
                let mut input = lab.input("truncated", "bash", json!({}), &noisy(), b"", Some(0), true, false);
                input["truncated"] = json!(true);
                input
            },
            "incomplete",
        ),
        (
            "small",
            lab.input(
                "small",
                "bash",
                json!({}),
                b"short",
                b"",
                Some(0),
                true,
                false,
            ),
            "small",
        ),
        (
            "binary",
            lab.input(
                "binary",
                "bash",
                json!({}),
                &[0xff; 200],
                b"",
                Some(0),
                true,
                false,
            ),
            "binary",
        ),
        (
            "oversize",
            lab.input(
                "oversize",
                "bash",
                json!({}),
                &vec![b'x'; 512 * 1024 + 1],
                b"",
                Some(0),
                true,
                false,
            ),
            "oversize",
        ),
        (
            "malformed",
            lab.input(
                "malformed",
                "bash",
                json!({"mode":"malformed"}),
                &noisy(),
                b"",
                Some(0),
                true,
                false,
            ),
            "malformed",
        ),
        (
            "larger",
            lab.input(
                "larger",
                "bash",
                json!({"mode":"larger"}),
                &noisy(),
                b"",
                Some(0),
                true,
                false,
            ),
            "unsafe_or_larger",
        ),
        (
            "timeout",
            lab.input(
                "timeout",
                "bash",
                json!({"mode":"timeout"}),
                &noisy(),
                b"",
                Some(0),
                true,
                false,
            ),
            "timeout",
        ),
    ];
    for (call, input, why) in cases {
        let result = lab.apply(input);
        assert_eq!(result["applied"], false, "{call}: {result}");
        assert_eq!(result["bypass"], why, "{call}: {result}");
        let original = lab.original(call);
        assert!(!original["raw_sha256"].as_str().unwrap().is_empty());
    }
}

#[test]
fn opencode_native_plugin_replaces_the_single_execution_before_the_next_model_input() {
    let root = tmp();
    let repo = repo(&root.path().join("native-repo"));
    let log = root.path().join("native.jsonl");
    let fixture = repo_root().join("fixtures/fake-harness/opencode-mod-fixture.mjs");
    let home = tempfile::Builder::new()
        .prefix("ovs-transform-native-")
        .tempdir_in("/private/tmp")
        .unwrap();
    let env = vec![
        ("OVERSEER_TEST_AUTO_DISABLED".into(), "1".into()),
        (
            "OVERSEER_OPENCODE_PATH".into(),
            fixture.display().to_string(),
        ),
        (
            "OVERSEER_CODEX_PATH".into(),
            "/nonexistent/harness-disabled-in-tests".into(),
        ),
        (
            "OVERSEER_CLAUDE_PATH".into(),
            "/nonexistent/harness-disabled-in-tests".into(),
        ),
        ("OVERSEER_SWARM_FIXTURE_API".into(), "1".into()),
        ("OVERSEER_CONTINUITY_PROBES".into(), "off".into()),
        ("OVERSEER_PUBLIC_STATUS".into(), "off".into()),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH".into(),
            "MOD_NATIVE_LOG".into(),
        ),
        ("MOD_NATIVE_LOG".into(), log.display().to_string()),
    ];
    let mut d = Daemon::new(home, env);
    d.spawn();
    let version = install(&d, &source(root.path()));
    bind(&d, &version);
    let run=run_id(&d.call("task.create",json!({"repo":repo,"harness":"opencode","profile_id":"system-opencode","workspace_mode":"worktree","prompt":"run the tests"})));
    let done = d.wait_done(&run, 20);
    assert_eq!(done["status"], "completed", "{done}");
    let rows: Vec<Value> = fs::read_to_string(&log)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(
        rows.iter().filter(|row| row["execution"] == 1).count(),
        1,
        "{rows:?}"
    );
    let after = rows.iter().find_map(|row| row["after"].as_str()).unwrap();
    assert!(
        after.contains("[Compressed tool result")
            && after.contains("warning: keep this café λ warning"),
        "{rows:?}; events={:?}",
        d.events(&run)
    );
    assert!(!after.contains("running tests\nrunning tests"));
    let events = d.events(&run);
    let model = events
        .iter()
        .filter(|event| event["kind"] == "output")
        .filter_map(|event| event["payload"]["text"].as_str())
        .find(|text| text.contains("model received:"));
    assert!(
        model.is_some_and(|text| text.contains("[Compressed tool result")),
        "{events:?}"
    );
    let measurement = d.call("mods.why", json!({"run_id":run}))["result_measurement"].clone();
    assert_eq!(measurement["transformed_results"], 1);
    assert_eq!(measurement["bypassed_results"], 0);
    assert!(
        measurement["raw_bytes_for_transformed_results"]
            .as_i64()
            .unwrap()
            > measurement["replacement_bytes"].as_i64().unwrap(),
        "{measurement}"
    );
    assert!(
        measurement["estimated_reduction_percent"].as_f64().unwrap() > 0.0,
        "{measurement}"
    );
    assert_eq!(measurement["reported_usage"]["samples"], 1, "{measurement}");
    assert_eq!(measurement["reported_turn_tokens"], 1, "{measurement}");
    assert_eq!(measurement["reported_cache_usage"], 0, "{measurement}");
    assert_eq!(measurement["reported_cost"], 0.0, "{measurement}");
    assert!(measurement["retrieval_overhead_bytes"].as_i64().unwrap() > 0, "{measurement}");
    let learning = rusqlite::Connection::open(d.home.path().join("overseer.sqlite.learning")).unwrap();
    learning.execute("INSERT INTO auto_measurements(event_seq,observed_ms,task_id,run_id,harness,profile_id,model,effort,input_tokens,output_tokens,cached_input_tokens,reasoning_output_tokens,cost_usd) VALUES(9001,1,'task',?1,'opencode','profile','light','low',100,20,30,5,0.01)",[&run]).unwrap();
    learning.execute("INSERT INTO auto_measurements(event_seq,observed_ms,task_id,run_id,harness,profile_id,model,effort,input_tokens,output_tokens,cached_input_tokens,reasoning_output_tokens,cost_usd) VALUES(9002,2,'task',?1,'opencode','profile','light','low',110,25,35,6,0.02)",[&run]).unwrap();
    let correlated = d.call("mods.why", json!({"run_id":run}))["result_measurement"].clone();
    assert_eq!(correlated["reported_usage"]["samples"], 3, "{correlated}");
    assert_eq!(correlated["reported_usage"]["input_tokens"], 211, "{correlated}");
    assert_eq!(correlated["reported_usage"]["output_tokens"], 45, "{correlated}");
    assert_eq!(correlated["reported_usage"]["cached_input_tokens"], 65, "{correlated}");
    assert_eq!(correlated["reported_usage"]["observations"]["cache"], 3, "{correlated}");
    assert_eq!(correlated["reported_usage"]["reasoning_output_tokens"], 11, "{correlated}");
    assert_eq!(correlated["reported_turn_tokens"], 267, "{correlated}");
    assert_eq!(correlated["reported_cache_usage"], 65, "{correlated}");
    assert!((correlated["reported_cost"].as_f64().unwrap() - 0.03).abs() < 0.000001, "{correlated}");
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let (turn, content): (String, String) = db
        .query_row(
            "SELECT turn_id,content FROM turn_mods WHERE run_id=?1",
            [&run],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    let saved: Value = serde_json::from_str(&content).unwrap();
    let cap = fs::read(
        saved["transform_private"]["capability_path"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    let original=d.call("mods.original",json!({"capability_b64":B64.encode(cap),"run_id":run,"turn_id":turn,"harness":"opencode","call_id":"call_native_fixture"}));
    assert_eq!(
        B64.decode(original["stdout_b64"].as_str().unwrap())
            .unwrap(),
        noisy()
    );

    let cancelled=run_id(&d.call("task.create",json!({"repo":repo,"harness":"opencode","profile_id":"system-opencode","workspace_mode":"worktree","prompt":"cancelled cargo test"})));
    let cancelled_done=d.wait_done(&cancelled,20);
    assert_eq!(cancelled_done["status"],"completed","{cancelled_done}");
    let rows:Vec<Value>=fs::read_to_string(&log).unwrap().lines().map(|line|serde_json::from_str(line).unwrap()).collect();
    let cancelled_after=rows.iter().rev().find(|row|row["cancelled"]==true).and_then(|row|row["after"].as_str()).unwrap();
    assert!(cancelled_after.contains("User aborted the command"),"{rows:?}");
    assert!(!cancelled_after.contains("[Compressed tool result"),"{rows:?}");
}

#[test]
fn an_unqualified_claude_code_version_is_an_explicit_gap_instead_of_claiming_replacement(){
 let root=tmp();let repo=repo(&root.path().join("claude-gap"));let fixture=repo_root().join("fixtures/fake-harness/claude-fixture.js");let home=tempfile::Builder::new().prefix("ovs-transform-claude-gap-").tempdir_in("/private/tmp").unwrap();let env=vec![("OVERSEER_TEST_AUTO_DISABLED".into(),"1".into()),("OVERSEER_CLAUDE_PATH".into(),fixture.display().to_string()),("OVERSEER_CODEX_PATH".into(),"/nonexistent/harness-disabled-in-tests".into()),("OVERSEER_OPENCODE_PATH".into(),"/nonexistent/harness-disabled-in-tests".into()),("OVERSEER_SWARM_FIXTURE_API".into(),"1".into()),("OVERSEER_CONTINUITY_PROBES".into(),"off".into()),("OVERSEER_PUBLIC_STATUS".into(),"off".into())];let mut d=Daemon::new(home, env);d.spawn();let version=install(&d,&source(root.path()));bind(&d,&version);
 let created=d.call("task.create",json!({"repo":repo,"harness":"claude","profile_id":"system-claude","workspace_mode":"worktree","prompt":"echo hello","model":"fixture"}));let run=run_id(&created);let _=d.wait_done(&run,20);let why=d.call("mods.why",json!({"run_id":run}));let decision=&why["desired"]["decisions"][0];assert_eq!(decision["status"],"unsupported_program","{why}");assert!(decision["reason"].as_str().unwrap().contains("has not been qualified"),"{why}");assert_eq!(why["support"]["native_result_transform"]["claude"],"installed_runtime_qualified:2.1.311,2.1.332,2.1.352");
}

#[test]
#[ignore]
fn installed_opencode_mock_provider_receives_only_the_transformed_result(){
 let bin=std::env::var_os("OVERSEER_OPENCODE_PROBE").map(PathBuf::from).or_else(||std::env::var_os("HOME").map(PathBuf::from).map(|home|home.join(".opencode/bin/opencode"))).filter(|path|path.exists()).expect("OpenCode is not installed");
 let root=tmp();let repo=repo(&root.path().join("installed-repo"));let port_file=root.path().join("mock.port");let log=root.path().join("mock.jsonl");
 let mut mock=Command::new("node").arg(repo_root().join("fixtures/mock-openai/server.js")).env("MOCK_PORT","0").env("MOCK_PORT_FILE",&port_file).env("MOCK_LOG",&log).spawn().unwrap();
 let deadline=Instant::now()+Duration::from_secs(10);while !port_file.exists()&&Instant::now()<deadline{std::thread::sleep(Duration::from_millis(25));}let port=fs::read_to_string(&port_file).unwrap();
 let home=tempfile::Builder::new().prefix("ovs-transform-installed-").tempdir_in("/private/tmp").unwrap();let env=vec![("OVERSEER_TEST_AUTO_DISABLED".into(),"1".into()),("OVERSEER_OPENCODE_PATH".into(),bin.display().to_string()),("OVERSEER_CODEX_PATH".into(),"/nonexistent/harness-disabled-in-tests".into()),("OVERSEER_CLAUDE_PATH".into(),"/nonexistent/harness-disabled-in-tests".into()),("OVERSEER_SWARM_FIXTURE_API".into(),"1".into()),("OVERSEER_CONTINUITY_PROBES".into(),"off".into()),("OVERSEER_PUBLIC_STATUS".into(),"off".into())];let mut d=Daemon::new(home, env);d.spawn();let version=install(&d,&source(root.path()));bind(&d,&version);
 let profile=d.call("profile.create",json!({"name":"OpenCode transformer probe","harness":"opencode"}));let config=PathBuf::from(profile["home"].as_str().unwrap()).join("config/opencode");fs::create_dir_all(&config).unwrap();let cfg=json!({"provider":{"mock":{"npm":"@ai-sdk/openai-compatible","options":{"baseURL":format!("http://127.0.0.1:{}/v1",port.trim())},"models":{"mock-coder":{"name":"Mock Coder","tool_call":true}}}},"model":"mock/mock-coder","small_model":"mock/mock-coder","autoupdate":false,"share":"disabled"});fs::write(config.join("opencode.json"),serde_json::to_vec_pretty(&cfg).unwrap()).unwrap();
 let run=run_id(&d.call("task.create",json!({"repo":repo,"harness":"opencode","profile_id":profile["id"],"model":"mock/mock-coder","workspace_mode":"worktree","prompt":"bashnoise"})));let done=d.wait_done(&run,90);assert_eq!(done["status"],"completed","{done}; {:?}",d.events(&run));
 let requests:Vec<Value>=fs::read_to_string(&log).unwrap().lines().map(|line|serde_json::from_str(line).unwrap()).collect();let observed=requests.iter().find(|row|row["last"]=="tool").expect("mock provider did not receive the tool result");assert_eq!(observed["saw_compressed_result"],true,"{requests:?}");assert_eq!(observed["saw_duplicate_raw_lines"],false,"{requests:?}");
 let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();let count:i64=db.query_row("SELECT count(*) FROM mod_raw_results WHERE run_id=?1",[&run],|row|row.get(0)).unwrap();assert_eq!(count,1,"the original command must execute exactly once");let (turn,content):(String,String)=db.query_row("SELECT turn_id,content FROM turn_mods WHERE run_id=?1",[&run],|row|Ok((row.get(0)?,row.get(1)?))).unwrap();let saved:Value=serde_json::from_str(&content).unwrap();let cap=fs::read(saved["transform_private"]["capability_path"].as_str().unwrap()).unwrap();let original=d.call("mods.original",json!({"capability_b64":B64.encode(cap),"run_id":run,"turn_id":turn,"harness":"opencode","call_id":db.query_row("SELECT call_id FROM mod_raw_results WHERE run_id=?1",[&run],|row|row.get::<_,String>(0)).unwrap()}));assert_eq!(B64.decode(original["stdout_b64"].as_str().unwrap()).unwrap(),noisy());
 let _=mock.kill();
}

