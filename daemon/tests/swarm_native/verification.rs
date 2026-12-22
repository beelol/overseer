//! Real local commands and an actual macOS sandbox. Harnesses remain scripted;
//! these tests do not use a provider, owner repository or owner credentials.
use super::integration_tests::{accept, call, drain, ok, patch, ready};
use super::*;

fn prepared(extra_files: &[(&str, &str)]) -> (World, String, String, Value) {
    let w = ready(json!([{"id":"a","title":"A","acceptance":"combined source check","deps":[]}]));
    for (name, text) in extra_files {
        let path = w.checkout.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
    if !extra_files.is_empty() {
        git(&w.checkout, &["add", "."]);
        git(&w.checkout, &["commit", "-qm", "project check inputs"]);
    }
    let (run, director, _) = start(&w, "isolated", "native-real-check");
    wait_trace(&w, step("dispatched", "director"), "director ready", 30);
    let token = member_token(&w.d, &director);
    accept(&w, &token, "a", &patch("a.txt", "a", "new A"));
    let integration = ok(
        &w,
        &token,
        "swarm_integrate",
        json!({"job_id":"a","artifact_id":"a-patch"}),
    );
    (w, run, token, integration)
}

fn command(id: &str, argv: &[&str], timeout: u64) -> Value {
    json!({"request_id":id,"argv":argv,"cwd":".","timeout_ms":timeout})
}

fn wait_check(w: &World, run: &str, id: &str) -> Value {
    let end = Instant::now() + Duration::from_secs(45);
    loop {
        let (status, code, out, err, raw): (String, Option<i32>, String, String, Option<String>) =
            db(&w.d)
                .query_row(
                    "SELECT status,exit_code,stdout,stderr,native_receipt FROM swarm_verifications
                WHERE run_id=?1 AND request_id=?2",
                    rusqlite::params![run, id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .unwrap();
        let value = json!({"status":status,"exit_code":code,"stdout":out,"stderr":err,
            "receipt":raw.map(|s|serde_json::from_str::<Value>(&s).unwrap())});
        if status != "running" {
            return value;
        }
        assert!(Instant::now() < end, "verification did not settle: {value}");
        std::thread::sleep(Duration::from_millis(25));
    }
}

fn saved_spec(w: &World, run: &str, id: &str) -> Value {
    let raw: String = db(&w.d)
        .query_row(
            "SELECT native_spec FROM swarm_verifications
        WHERE run_id=?1 AND request_id=?2",
            rusqlite::params![run, id],
            |r| r.get(0),
        )
        .unwrap();
    serde_json::from_str(&raw).unwrap()
}

fn completion(w: &World, token: &str) -> Value {
    call(
        w,
        token,
        "swarm_complete",
        json!({"summary":"A integrated","verification":"claimed pass",
        "checks":[{"job_id":"a","outcome":"passed","evidence":["a-patch"]}]}),
    )
}

fn denied(w: &World, token: &str, request: Value, reason: &str) {
    let result = call(w, token, "swarm_verify", request);
    assert_eq!(result["is_error"], true, "{result}");
    assert!(
        result["text"].as_str().unwrap().contains(reason),
        "{result}"
    );
}

#[test]
fn native_checks_record_real_exit_exact_commit_and_replay_without_executing_again() {
    let (mut w, run, token, integration) = prepared(&[]);
    super::serial_audit_tests::enable_completion_audio(&w);
    let owner = fingerprint(&w.checkout);
    drain(&w, &token, &run);
    assert_eq!(completion(&w, &token)["is_error"], true);
    // A legacy/fixture pass is never authority for a normally confirmed run.
    db(&w.d).execute("INSERT INTO swarm_verifications(run_id,request_id,generation,revision,commit_sha,
        verifier_sha256,status,exit_code,created_ms) SELECT id,'fixture-pass',generation,revision,?2,'fixture', 'passed',0,1
        FROM swarm_runs WHERE id=?1",rusqlite::params![run,integration["commit"].as_str().unwrap()]).unwrap();
    assert_eq!(completion(&w, &token)["is_error"], true);
    let failed = command(
        "failure",
        &["/bin/sh", "-c", "printf 'passed by model'; exit 7"],
        10_000,
    );
    ok(&w, &token, "swarm_verify", failed.clone());
    let failure = wait_check(&w, &run, "failure");
    assert_eq!(failure["status"], "failed", "{failure}");
    assert_eq!(failure["exit_code"], 7);
    assert_eq!(completion(&w, &token)["is_error"], true);
    super::serial_audit_tests::assert_no_completion_audio(&w);
    let request = command("success",&["/bin/sh","-c",
        "test \"$(cat a.txt)\" = 'new A' && test \"$(cat b.txt)\" = b && test ! -e .git && printf ran >> executions"],10_000);
    let launched = ok(&w, &token, "swarm_verify", request.clone());
    assert_eq!(launched["commit"], integration["commit"]);
    let success = wait_check(&w, &run, "success");
    assert_eq!(success["status"], "passed", "{success}");
    let spec = saved_spec(&w, &run, "success");
    let source = Path::new(spec["source"].as_str().unwrap());
    assert_eq!(
        std::fs::read_to_string(source.join("executions")).unwrap(),
        "ran"
    );
    assert_eq!(
        ok(&w, &token, "swarm_verify", request.clone())["duplicate"],
        true
    );
    denied(
        &w,
        &token,
        command("success", &["/usr/bin/true"], 10_000),
        "different input",
    );
    w.d.kill9();
    w.d.spawn();
    assert_eq!(ok(&w, &token, "swarm_verify", request)["status"], "passed");
    assert_eq!(
        std::fs::read_to_string(source.join("executions")).unwrap(),
        "ran"
    );
    assert_eq!(fingerprint(&w.checkout), owner);
    assert_eq!(completion(&w, &token)["status"], "completed");
    let nonlocal = w.d.call("swarm.get", json!({"id":run}));
    assert!(nonlocal["completion"].get("review").is_none());
    assert_eq!(w.d.call("swarm.list", json!({}))["runs"][0]["completion"],
        json!({"valid":true,"integrated":true}), "the local review is opt-in");
    let captured = || std::fs::read_to_string(w.dir.path().join("audio.log")).unwrap_or_default();
    let deadline = Instant::now() + Duration::from_secs(5);
    while !captured().lines().any(|line| line == "folder:swarm_complete") {
        assert!(Instant::now() < deadline, "native completion never reached the selected pack: {}", captured());
        std::thread::sleep(Duration::from_millis(25));
    }
    assert_eq!(completion(&w, &token)["duplicate"], true);
    w.d.kill9();
    w.d.spawn();
    std::thread::sleep(Duration::from_millis(500));
    let audio = captured();
    assert_eq!(audio.lines().filter(|line| *line == "folder:swarm_complete").count(), 1, "{audio}");
    assert_eq!(audio.lines().filter(|line| *line == "folder:agent_complete").count(), 0, "{audio}");
}

#[test]
fn native_checks_prepare_committed_npm_tarball_and_pin_replays() {
    let w = ready(json!([{
        "id":"a","title":"A","acceptance":"npm dependency check","deps":[]
    }]));
    let package = w.checkout.join("vendor/fixture-dep/package");
    std::fs::create_dir_all(&package).unwrap();
    std::fs::write(
        package.join("package.json"),
        r#"{"name":"fixture-dep","version":"1.0.0","main":"index.js"}"#,
    )
    .unwrap();
    std::fs::write(
        package.join("index.js"),
        "module.exports = { value: 17 };\n",
    )
    .unwrap();
    let tarball = w.checkout.join("vendor/fixture-dep-1.0.0.tgz");
    let packed = std::process::Command::new("/usr/bin/tar")
        .current_dir(w.checkout.join("vendor/fixture-dep"))
        .args(["-czf", tarball.to_str().unwrap(), "package"])
        .output()
        .unwrap();
    assert!(
        packed.status.success(),
        "tar: {}",
        String::from_utf8_lossy(&packed.stderr)
    );
    use base64::Engine;
    use sha2::{Digest, Sha512};
    let integrity = base64::engine::general_purpose::STANDARD
        .encode(Sha512::digest(std::fs::read(&tarball).unwrap()));
    std::fs::write(
        w.checkout.join("package.json"),
        r#"{"name":"swarm-npm-fixture","version":"1.0.0","scripts":{"test":"node test.js"},"dependencies":{"fixture-dep":"file:vendor/fixture-dep-1.0.0.tgz"}}"#,
    )
    .unwrap();
    std::fs::write(
        w.checkout.join("package-lock.json"),
        serde_json::to_vec_pretty(&json!({
            "name":"swarm-npm-fixture", "version":"1.0.0", "lockfileVersion":3, "requires":true,
            "packages":{
                "":{"name":"swarm-npm-fixture","version":"1.0.0","dependencies":{"fixture-dep":"file:vendor/fixture-dep-1.0.0.tgz"}},
                "node_modules/fixture-dep":{"version":"1.0.0","resolved":"file:vendor/fixture-dep-1.0.0.tgz","integrity":format!("sha512-{integrity}")}
            }
        }))
        .unwrap(),
    )
    .unwrap();
    std::fs::write(
        w.checkout.join("test.js"),
        "if (require('fixture-dep').value !== 17) process.exit(1);\n",
    )
    .unwrap();
    git(&w.checkout, &["add", "."]);
    git(&w.checkout, &["commit", "-qm", "npm dependency fixture"]);

    let (run, director, _) = start(&w, "isolated", "native-npm-check");
    wait_trace(&w, step("dispatched", "director"), "director ready", 30);
    let token = member_token(&w.d, &director);
    accept(&w, &token, "a", &patch("a.txt", "a", "new A"));
    let integration = ok(
        &w,
        &token,
        "swarm_integrate",
        json!({"job_id":"a","artifact_id":"a-patch"}),
    );
    drain(&w, &token, &run);
    let mut request = command("npm-dependency", &["npm", "test"], 120_000);
    request["dependencies"] = json!({"npm":{"package_dirs":["."]}});
    let launched = ok(&w, &token, "swarm_verify", request.clone());
    assert_eq!(launched["commit"], integration["commit"]);
    let result = wait_check(&w, &run, "npm-dependency");
    assert_eq!(result["status"], "passed", "{result}");
    assert_eq!(result["exit_code"], 0);
    let replay = ok(&w, &token, "swarm_verify", request.clone());
    assert_eq!(replay["dependencies"]["npm"][0]["package_dir"], ".");
    assert_eq!(replay["dependencies"]["npm"][0]["tarballs"], 1);
    assert_eq!(replay["receipt"]["reaped"], true);
    assert_eq!(replay["duplicate"], true);
    let spec = saved_spec(&w, &run, "npm-dependency");
    assert_eq!(
        spec["dependencies"]["npm"][0]["tarballs"][0]["resolved"],
        "file:vendor/fixture-dep-1.0.0.tgz"
    );
    assert_eq!(
        ok(&w, &token, "swarm_verify", request.clone())["duplicate"],
        true
    );

    request["dependencies"]["npm"]["package_dirs"] = json!(["vendor"]);
    denied(&w, &token, request, "different input");
    w.d.call("swarm.stop", json!({"run_id":run}));
}

#[test]
fn native_checks_prepare_committed_cargo_archive_and_pin_replays_offline() {
    use sha2::{Digest, Sha256};
    use std::process::Command;

    let w = ready(json!([{
        "id":"a","title":"A","acceptance":"Cargo dependency check","deps":[]
    }]));
    let vendor = w.checkout.join("vendor");
    let crate_root = vendor.join("fixture-dep-1.0.0");
    std::fs::create_dir_all(crate_root.join("src")).unwrap();
    std::fs::write(
        crate_root.join("Cargo.toml"),
        "[package]\nname='fixture-dep'\nversion='1.0.0'\nedition='2021'\n[lib]\npath='src/lib.rs'\n",
    )
    .unwrap();
    std::fs::write(
        crate_root.join("src/lib.rs"),
        "pub fn answer() -> u32 { 42 }\n",
    )
    .unwrap();
    let tarball = vendor.join("fixture-dep-1.0.0.crate");
    let packed = Command::new("/usr/bin/tar")
        .env("COPYFILE_DISABLE", "1")
        .args([
            "--format=ustar",
            "-czf",
            tarball.to_str().unwrap(),
            "-C",
            vendor.to_str().unwrap(),
            "fixture-dep-1.0.0",
        ])
        .output()
        .unwrap();
    assert!(
        packed.status.success(),
        "tar: {}",
        String::from_utf8_lossy(&packed.stderr)
    );
    let checksum = format!("{:x}", Sha256::digest(std::fs::read(&tarball).unwrap()));
    std::fs::write(
        w.checkout.join("Cargo.toml"),
        "[package]\nname='swarm-cargo-fixture'\nversion='0.1.0'\nedition='2021'\n[dependencies]\nfixture-dep='=1.0.0'\n",
    )
    .unwrap();
    std::fs::create_dir_all(w.checkout.join("src")).unwrap();
    std::fs::write(
        w.checkout.join("src/lib.rs"),
        "pub fn value() -> u32 { fixture_dep::answer() }\n",
    )
    .unwrap();
    std::fs::write(
        w.checkout.join("Cargo.lock"),
        format!(
            "version = 4\n\n[[package]]\nname = 'swarm-cargo-fixture'\nversion = '0.1.0'\ndependencies = ['fixture-dep']\n\n[[package]]\nname = 'fixture-dep'\nversion = '1.0.0'\nsource = 'registry+https://github.com/rust-lang/crates.io-index'\nchecksum = '{checksum}'\n"
        ),
    )
    .unwrap();
    git(&w.checkout, &["add", "."]);
    git(&w.checkout, &["commit", "-qm", "Cargo dependency fixture"]);

    let (run, director, _) = start(&w, "isolated", "native-cargo-check");
    wait_trace(&w, step("dispatched", "director"), "director ready", 30);
    let token = member_token(&w.d, &director);
    accept(&w, &token, "a", &patch("a.txt", "a", "new A"));
    let integration = ok(
        &w,
        &token,
        "swarm_integrate",
        json!({"job_id":"a","artifact_id":"a-patch"}),
    );
    drain(&w, &token, &run);
    let mut request = command("cargo-dependency", &["cargo", "check"], 120_000);
    request["dependencies"] = json!({"cargo":{
        "package_dirs":["."],
        "local_crate_archives":[{"name":"fixture-dep","version":"1.0.0","path":"vendor/fixture-dep-1.0.0.crate"}]
    }});
    let launched = ok(&w, &token, "swarm_verify", request.clone());
    assert_eq!(launched["commit"], integration["commit"]);
    let result = wait_check(&w, &run, "cargo-dependency");
    assert_eq!(result["status"], "passed", "{result}");
    assert_eq!(result["exit_code"], 0);
    assert_eq!(result["receipt"]["reaped"], true);
    let spec = saved_spec(&w, &run, "cargo-dependency");
    assert_eq!(
        spec["dependencies"]["cargo"]["packages"][0]["name"],
        "fixture-dep"
    );
    assert_eq!(
        spec["dependencies"]["cargo"]["packages"][0]["checksum"],
        checksum
    );
    assert_eq!(
        spec["dependencies"]["cargo"]["packages"][0]["archive"]["kind"],
        "committed"
    );
    let scratch = Path::new(spec["scratch"].as_str().unwrap());
    assert_eq!(
        Path::new(spec["runtime"]["env"]["CARGO_HOME"].as_str().unwrap()),
        scratch.join("cargo_home")
    );
    assert_eq!(
        Path::new(spec["runtime"]["env"]["CARGO_TARGET_DIR"].as_str().unwrap()),
        scratch.join("cargo_target_dir")
    );
    assert_eq!(spec["runtime"]["env"]["CARGO_NET_OFFLINE"], "true");
    let owner_cargo = Path::new(&std::env::var("HOME").unwrap()).join(".cargo");
    assert!(
        !spec["sandbox"]
            .as_str()
            .unwrap()
            .contains(owner_cargo.to_str().unwrap()),
        "verification sandbox must not read the owner's Cargo cache"
    );
    let replay = ok(&w, &token, "swarm_verify", request.clone());
    assert_eq!(replay["dependencies"]["cargo"]["crates"], 1);
    assert_eq!(replay["receipt"]["reaped"], true);
    assert_eq!(replay["duplicate"], true);
    let mut changed = request.clone();
    changed["dependencies"]["cargo"]["local_crate_archives"][0]["path"] =
        json!("vendor/other.crate");
    denied(&w, &token, changed, "different input");
    w.d.call("swarm.stop", json!({"run_id":run}));
}

#[test]
fn native_npm_preparation_stop_daemon_loss_and_deadline_never_execute_or_replay_check() {
    use base64::Engine;
    use sha2::{Digest, Sha512};
    use std::os::unix::fs::{symlink, PermissionsExt};

    for action in ["stop", "daemon-loss", "deadline"] {
        let dir = tmp();
        let install = dir.path().join("private-node");
        let bin = install.join("bin");
        let package = install.join("lib/node_modules/npm");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::create_dir_all(package.join("bin")).unwrap();
        std::fs::write(
            package.join("package.json"),
            r#"{"name":"npm","version":"0.0.0-fixture"}"#,
        )
        .unwrap();
        let cli = package.join("bin/npm-cli.js");
        // Only the cache-add preparation command creates these markers. The
        // project check is a separate command below and writes check-started.
        // Hold an ordinary descendant too, so cleanup must drain the group.
        std::fs::write(
            &cli,
            r#"#!/bin/sh
set -eu
[ "$1" = cache ] && [ "$2" = add ] || exit 71
printf 'cache-add\n' >> prep-calls
printf '%s\n' "$$" > prep-npm-pid
/bin/sleep 120 &
printf '%s\n' "$!" > prep-descendant-pid
printf ready > prep-ready
wait "$!"
"#,
        )
        .unwrap();
        std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
        symlink("../lib/node_modules/npm/bin/npm-cli.js", bin.join("npm")).unwrap();
        let cli = std::fs::canonicalize(cli).unwrap();
        let mut search = vec![bin];
        search.extend(std::env::split_paths(
            &std::env::var_os("PATH").unwrap_or_default(),
        ));
        let path = std::env::join_paths(search).unwrap();
        let mut w = world_in(
            dir,
            &[
                ("OVERSEER_SWARM_FIXTURE_API", "0"),
                ("PATH", path.to_str().unwrap()),
            ],
        );
        w.d.call("agents.limit.set", json!({"max_active":1}));
        w.d.call(
            "swarm.policy.set",
            json!({"scope":"application","allowed_targets":["system-claude"]}),
        );
        std::fs::write(&w.script, json!({"trace":w.trace,"gate":w.gate,
            "jobs":[{"id":"a","title":"A","acceptance":"check after dependency preparation","deps":[]}],
            "dispatch":[]}).to_string()).unwrap();
        // Tiny integrity-pinned input is enough: the fake npm holds before
        // archive parsing. The adjacent real-npm test covers actual extraction.
        let body = b"fixture archive bytes";
        let integrity = base64::engine::general_purpose::STANDARD.encode(Sha512::digest(body));
        std::fs::write(w.checkout.join("dep.tgz"), body).unwrap();
        std::fs::write(w.checkout.join("package.json"),
            r#"{"name":"prep-cancel","version":"1.0.0","dependencies":{"fixture-dep":"file:dep.tgz"}}"#).unwrap();
        std::fs::write(w.checkout.join("package-lock.json"), json!({
            "name":"prep-cancel","version":"1.0.0","lockfileVersion":3,"packages":{
                "":{"name":"prep-cancel","version":"1.0.0","dependencies":{"fixture-dep":"file:dep.tgz"}},
                "node_modules/fixture-dep":{"version":"1.0.0","resolved":"file:dep.tgz","integrity":format!("sha512-{integrity}")}
            }}).to_string()).unwrap();
        git(&w.checkout, &["add", "."]);
        git(
            &w.checkout,
            &["commit", "-qm", "dependency cancellation fixture"],
        );
        let (run, director, _) = start(&w, "isolated", "npm-prep-cancel");
        wait_trace(&w, step("dispatched", "director"), "director ready", 30);
        let token = member_token(&w.d, &director);
        accept(&w, &token, "a", &patch("a.txt", "a", "new A"));
        ok(
            &w,
            &token,
            "swarm_integrate",
            json!({"job_id":"a","artifact_id":"a-patch"}),
        );
        drain(&w, &token, &run);
        let mut request = command(
            "prep-cancel",
            &["/bin/sh", "-c", "printf check > check-started"],
            // The deadline counts from the request, so it includes materializing the source
            // before npm starts. Keep it well past a loaded Mac's start-up (5 s was not: the
            // deadline fired before cache-add began), and the others far past it.
            if action == "deadline" { 20_000 } else { 60_000 },
        );
        request["dependencies"] = json!({"npm":{"package_dirs":["."]}});
        ok(&w, &token, "swarm_verify", request.clone());
        let spec = saved_spec(&w, &run, "prep-cancel");
        assert_eq!(spec["dependencies"]["npm_program"], cli.to_str().unwrap());
        let source = Path::new(spec["source"].as_str().unwrap());
        let end = Instant::now() + Duration::from_secs(20);
        while !source.join("prep-ready").exists() {
            assert!(
                Instant::now() < end,
                "{action}: npm cache-add did not start"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        let journal: Value = serde_json::from_slice(
            &std::fs::read(Path::new(spec["operation"].as_str().unwrap()).join("journal.json"))
                .unwrap(),
        )
        .unwrap();
        let leader = journal["child"]["pid"].as_i64().unwrap() as i32;
        let leader_birth: [u64; 2] =
            serde_json::from_value(journal["child"]["birth"].clone()).unwrap();
        let _cleanup = OwnedGroup {
            pid: leader,
            birth: leader_birth,
            child: None,
        };
        let mut descendants = Vec::new();
        for marker in ["prep-npm-pid", "prep-descendant-pid"] {
            let pid: i32 = std::fs::read_to_string(source.join(marker))
                .unwrap()
                .trim()
                .parse()
                .unwrap();
            let identity =
                birth(pid).expect("preparation process must be alive before cancellation");
            assert_eq!(
                unsafe { libc::getpgid(pid) },
                leader,
                "{marker} escaped the owned group"
            );
            descendants.push((pid, identity));
        }
        assert_eq!(
            std::fs::read_to_string(source.join("prep-calls")).unwrap(),
            "cache-add\n"
        );
        assert!(
            !source.join("check-started").exists(),
            "check ran before preparation settled"
        );
        assert_eq!(
            count(
                &w.d,
                "SELECT COUNT(*) FROM swarm_verifications WHERE run_id=?1 AND status='running'",
                &run
            ),
            1
        );
        match action {
            "stop" => {
                w.d.call("swarm.stop", json!({"run_id":run}));
            }
            "daemon-loss" => {
                w.d.kill9();
                w.d.spawn();
            }
            "deadline" => {} // The persisted short deadline must cancel the held preparation.
            _ => unreachable!(),
        }
        let result = wait_check(&w, &run, "prep-cancel");
        assert_eq!(result["status"], "interrupted", "{action}: {result}");
        assert_eq!(result["receipt"]["reaped"], true, "{action}: {result}");
        assert!(
            result["receipt"]["started"].as_bool().unwrap(),
            "the owned child must have received GO"
        );
        if action == "deadline" {
            assert!(
                result["stderr"].as_str().unwrap().contains("deadline"),
                "{result}"
            );
        }
        for (pid, identity) in descendants {
            assert_ne!(
                birth(pid),
                Some(identity),
                "{action}: preparation descendant survived"
            );
        }
        assert_ne!(
            birth(leader),
            Some(leader_birth),
            "{action}: preparation leader survived"
        );
        assert_eq!(
            unsafe { libc::kill(-leader, 0) },
            -1,
            "{action}: owned process group survived"
        );
        assert_eq!(
            std::io::Error::last_os_error().raw_os_error(),
            Some(libc::ESRCH)
        );
        // Stop may revoke the member token. Otherwise replay must return the
        // interrupted receipt, including after daemon loss, without a new GO.
        let replay = w.d.try_call(
            "overseer.tool",
            json!({"token":token,"name":"swarm_verify","arguments":request}),
        );
        match replay {
            Ok(reply) if reply["is_error"] != true => {
                let replay: Value = serde_json::from_str(reply["text"].as_str().unwrap()).unwrap();
                assert_eq!(replay["duplicate"], true, "{action}: {replay}");
                assert_eq!(replay["status"], "interrupted", "{action}: {replay}");
            }
            other => assert_eq!(action, "stop", "unexpected replay refusal: {other:?}"),
        }
        assert_eq!(
            count(
                &w.d,
                "SELECT COUNT(*) FROM swarm_verifications WHERE run_id=?1",
                &run
            ),
            1
        );
        assert_eq!(
            std::fs::read_to_string(source.join("prep-calls")).unwrap(),
            "cache-add\n"
        );
        assert!(
            !source.join("check-started").exists(),
            "{action}: cancelled check executed or replayed"
        );
        if action != "stop" {
            w.d.call("swarm.stop", json!({"run_id":run}));
        }
    }
}

#[test]
fn native_checks_reject_scope_and_audit_without_creating_an_execution() {
    let w = ready(json!([{"id":"a","title":"A","acceptance":"inspect","deps":[]}]));
    let (run, director, back) = start(&w, "none", "audit-no-checks");
    assert_eq!(back["readback"]["combined_checks"]["authority"], "none");
    wait_trace(&w, step("dispatched", "director"), "audit director", 30);
    let token = member_token(&w.d, &director);
    denied(
        &w,
        &token,
        command("audit", &["/usr/bin/true"], 1000),
        "isolated source permission",
    );
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_verifications WHERE run_id=?1",
            &run
        ),
        0
    );
    w.d.call("swarm.stop", json!({"run_id":run}));

    let (w, run, token, _) = prepared(&[]);
    for (id, cwd) in [("absolute", "/tmp"), ("parent", "../outside")] {
        let mut request = command(id, &["/usr/bin/true"], 1000);
        request["cwd"] = json!(cwd);
        denied(&w, &token, request, "private source");
    }
    for key in ["env", "runtime_roots", "repo", "commit"] {
        let mut request = command("extra", &["/usr/bin/true"], 1000);
        request[key] = json!("/tmp");
        denied(&w, &token, request, "unknown argument");
    }
    denied(
        &w,
        &token,
        command("outside", &[w.script.to_str().unwrap()], 1000),
        "runtime unavailable",
    );
    let raw: String = db(&w.d)
        .query_row(
            "SELECT repository_scope FROM swarm_runs WHERE id=?1",
            [&run],
            |r| r.get(0),
        )
        .unwrap();
    let mut scopes: Value = serde_json::from_str(&raw).unwrap();
    let extra = scopes[0].clone();
    scopes.as_array_mut().unwrap().push(extra);
    db(&w.d)
        .execute(
            "UPDATE swarm_runs SET repository_scope=?2 WHERE id=?1",
            rusqlite::params![run, scopes.to_string()],
        )
        .unwrap();
    denied(
        &w,
        &token,
        command("multi", &["/usr/bin/true"], 1000),
        "exactly one",
    );
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_verifications WHERE run_id=?1",
            &run
        ),
        0
    );
    w.d.call("swarm.stop", json!({"run_id":run}));
}

#[test]
fn native_checks_preserve_owner_files_and_deny_network_and_receipt_writes() {
    let (w, run, token, _) = prepared(&[]);
    let secret = w.dir.path().join("owner-private.txt");
    std::fs::write(&secret, "private fixture value").unwrap();
    let source_before = fingerprint(&w.checkout);
    for (id, script) in [
        ("read-owner", format!("cat '{}'", secret.display())),
        (
            "write-owner",
            format!("printf bad > '{}'", secret.display()),
        ),
        (
            "forge-receipt",
            "printf '{\"status\":\"passed\"}' > ../journal.json".into(),
        ),
    ] {
        ok(
            &w,
            &token,
            "swarm_verify",
            command(id, &["/bin/sh", "-c", &script], 10_000),
        );
        let result = wait_check(&w, &run, id);
        assert_eq!(result["status"], "failed", "{id}: {result}");
    }
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    ok(
        &w,
        &token,
        "swarm_verify",
        command(
            "network",
            &["/usr/bin/curl", "--noproxy", "*", "--max-time", "2", &url],
            5000,
        ),
    );
    let result = wait_check(&w, &run, "network");
    assert_eq!(result["status"], "failed", "{result}");
    assert_eq!(
        listener.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
    assert_eq!(
        std::fs::read_to_string(secret).unwrap(),
        "private fixture value"
    );
    assert_eq!(fingerprint(&w.checkout), source_before);
    w.d.call("swarm.stop", json!({"run_id":run}));
}

#[test]
fn native_checks_invalidate_source_mutation_receipt_tampering_and_new_commit() {
    let (w, run, token, integration) = prepared(&[]);
    ok(
        &w,
        &token,
        "swarm_verify",
        command(
            "mutate",
            &["/bin/sh", "-c", "printf changed > a.txt"],
            10_000,
        ),
    );
    let result = wait_check(&w, &run, "mutate");
    assert_eq!(result["status"], "interrupted", "{result}");
    assert_eq!(result["exit_code"], 0);
    assert_eq!(
        std::fs::read_to_string(
            Path::new(integration["workspace_path"].as_str().unwrap()).join("a.txt")
        )
        .unwrap(),
        "new A\n"
    );
    ok(
        &w,
        &token,
        "swarm_verify",
        command("clean", &["/usr/bin/true"], 10_000),
    );
    assert_eq!(wait_check(&w, &run, "clean")["status"], "passed");
    drain(&w, &token, &run);
    let receipt: String = db(&w.d)
        .query_row(
            "SELECT native_receipt FROM swarm_verifications WHERE run_id=?1 AND request_id='clean'",
            [&run],
            |r| r.get(0),
        )
        .unwrap();
    db(&w.d).execute("UPDATE swarm_verifications SET native_receipt=json_set(native_receipt,'$.spec_sha256','forged')
        WHERE run_id=?1 AND request_id='clean'",[&run]).unwrap();
    assert_eq!(completion(&w, &token)["is_error"], true);
    db(&w.d).execute("UPDATE swarm_verifications SET native_receipt=?2 WHERE run_id=?1 AND request_id='clean'",
        rusqlite::params![run,receipt]).unwrap();
    let workspace = Path::new(integration["workspace_path"].as_str().unwrap());
    git(
        workspace,
        &[
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "commit",
            "--allow-empty",
            "-qm",
            "new integration",
        ],
    );
    let next = git(workspace, &["rev-parse", "HEAD"]);
    db(&w.d)
        .execute(
            "UPDATE swarm_integrations SET current_commit=?2 WHERE run_id=?1",
            rusqlite::params![run, next],
        )
        .unwrap();
    assert_eq!(completion(&w, &token)["is_error"], true);
    w.d.call("swarm.stop", json!({"run_id":run}));
}

#[test]
fn native_checks_bound_output_timeout_and_cleanup_group_after_parent_success() {
    let (w, run, token, _) = prepared(&[]);
    ok(
        &w,
        &token,
        "swarm_verify",
        command(
            "output",
            &[
                "/bin/sh",
                "-c",
                "while :; do printf xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx; done",
            ],
            10_000,
        ),
    );
    let output = wait_check(&w, &run, "output");
    assert_eq!(output["status"], "interrupted", "{output}");
    assert!(output["stdout"].as_str().unwrap().len() <= 256 * 1024);
    assert!(
        output["stderr"].as_str().unwrap().contains("output limit"),
        "{output}"
    );
    ok(
        &w,
        &token,
        "swarm_verify",
        command("timeout", &["/bin/sleep", "30"], 1000),
    );
    let timeout = wait_check(&w, &run, "timeout");
    assert_eq!(timeout["status"], "interrupted", "{timeout}");
    assert!(
        timeout["stderr"].as_str().unwrap().contains("deadline"),
        "{timeout}"
    );
    ok(
        &w,
        &token,
        "swarm_verify",
        command(
            "children",
            &["/bin/sh", "-c", "sleep 30 & echo $! > child-pid; exit 0"],
            10_000,
        ),
    );
    let children = wait_check(&w, &run, "children");
    assert_eq!(children["status"], "passed", "{children}");
    let spec = saved_spec(&w, &run, "children");
    let pid: i32 =
        std::fs::read_to_string(Path::new(spec["source"].as_str().unwrap()).join("child-pid"))
            .unwrap()
            .trim()
            .parse()
            .unwrap();
    assert_eq!(
        unsafe { libc::kill(pid, 0) },
        -1,
        "test child survived group cleanup"
    );
    w.d.call("swarm.stop", json!({"run_id":run}));
}

fn wait_started(w: &World, run: &str, id: &str) {
    let spec = saved_spec(w, run, id);
    let end = Instant::now() + Duration::from_secs(10);
    let marker = Path::new(spec["source"].as_str().unwrap()).join("started");
    while !marker.exists() {
        assert!(Instant::now() < end, "check did not start");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn native_checks_stop_and_daemon_loss_settle_without_replaying_commands() {
    for restart in [false, true] {
        let (mut w, run, token, _) = prepared(&[]);
        let request = command(
            "long",
            &["/bin/sh", "-c", "printf once >> started; sleep 30"],
            30_000,
        );
        ok(&w, &token, "swarm_verify", request.clone());
        wait_started(&w, &run, "long");
        if restart {
            w.d.kill9();
            w.d.spawn();
        } else {
            w.d.call("swarm.stop", json!({"run_id":run}));
        }
        let result = wait_check(&w, &run, "long");
        assert_eq!(result["status"], "interrupted", "{result}");
        let spec = saved_spec(&w, &run, "long");
        assert_eq!(
            std::fs::read_to_string(Path::new(spec["source"].as_str().unwrap()).join("started"))
                .unwrap(),
            "once"
        );
        if restart {
            assert_eq!(ok(&w, &token, "swarm_verify", request)["duplicate"], true);
            assert_eq!(
                count(
                    &w.d,
                    "SELECT COUNT(*) FROM swarm_verifications WHERE run_id=?1",
                    &run
                ),
                1
            );
            w.d.call("swarm.stop", json!({"run_id":run}));
        }
    }
}

fn birth(pid: i32) -> Option<[u64; 2]> {
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::zeroed();
    let size = std::mem::size_of::<libc::proc_bsdinfo>();
    let got = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDTBSDINFO,
            0,
            info.as_mut_ptr().cast(),
            size as i32,
        )
    };
    if got != size as i32 {
        return None;
    }
    let info = unsafe { info.assume_init() };
    Some([info.pbi_start_tvsec, info.pbi_start_tvusec])
}

struct OwnedGroup {
    pid: i32,
    birth: [u64; 2],
    child: Option<std::process::Child>,
}
impl Drop for OwnedGroup {
    fn drop(&mut self) {
        if birth(self.pid) == Some(self.birth) {
            unsafe {
                libc::kill(-self.pid, libc::SIGKILL);
            }
        }
        if let Some(child) = &mut self.child {
            let _ = child.wait();
        }
    }
}

#[test]
fn native_checks_recover_supervisor_sigkill_using_recorded_child_identity() {
    let (w, run, token, _) = prepared(&[]);
    let request = command(
        "supervisor-loss",
        &["/bin/sh", "-c", "printf once >> started; sleep 30"],
        30_000,
    );
    ok(&w, &token, "swarm_verify", request.clone());
    wait_started(&w, &run, "supervisor-loss");
    let spec = saved_spec(&w, &run, "supervisor-loss");
    let journal: Value = serde_json::from_slice(
        &std::fs::read(Path::new(spec["operation"].as_str().unwrap()).join("journal.json"))
            .unwrap(),
    )
    .unwrap();
    let pid = journal["child"]["pid"].as_i64().unwrap() as i32;
    let child_birth: [u64; 2] = serde_json::from_value(journal["child"]["birth"].clone()).unwrap();
    let _cleanup = OwnedGroup {
        pid,
        birth: child_birth,
        child: None,
    };
    let supervisor = journal["supervisor"]["pid"].as_i64().unwrap() as i32;
    assert_eq!(unsafe { libc::kill(supervisor, libc::SIGKILL) }, 0);
    let result = wait_check(&w, &run, "supervisor-loss");
    assert_eq!(result["status"], "interrupted", "{result}");
    assert!(
        result["stderr"]
            .as_str()
            .unwrap()
            .contains("supervisor lost"),
        "{result}"
    );
    assert_ne!(
        birth(pid),
        Some(child_birth),
        "owned command survived recovery"
    );
    assert_eq!(ok(&w, &token, "swarm_verify", request)["duplicate"], true);
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_verifications WHERE run_id=?1",
            &run
        ),
        1
    );
    w.d.call("swarm.stop", json!({"run_id":run}));
}

#[test]
fn native_checks_keep_unknown_group_pending_without_signalling_reused_identity() {
    use std::os::unix::process::CommandExt;
    let (mut w, run, token, _) = prepared(&[]);
    let request = command("unknown-exit", &["/usr/bin/true"], 10_000);
    ok(&w, &token, "swarm_verify", request.clone());
    assert_eq!(wait_check(&w, &run, "unknown-exit")["status"], "passed");
    let spec = saved_spec(&w, &run, "unknown-exit");
    let path = Path::new(spec["operation"].as_str().unwrap()).join("journal.json");
    let mut journal: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    let supervisor = journal["supervisor"]["pid"].as_i64().unwrap() as i32;
    let original_birth: [u64; 2] =
        serde_json::from_value(journal["supervisor"]["birth"].clone()).unwrap();
    let end = Instant::now() + Duration::from_secs(5);
    while birth(supervisor) == Some(original_birth) {
        assert!(Instant::now() < end, "completed supervisor remained alive");
        std::thread::sleep(Duration::from_millis(20));
    }
    w.d.kill9();
    // Simulate an old persisted PID now identifying an unrelated live process.
    // The fixture owns this process and always reaps it, even on assertion failure.
    let child = std::process::Command::new("/bin/sleep")
        .arg("30")
        .process_group(0)
        .spawn()
        .unwrap();
    let pid = child.id() as i32;
    let cleanup = OwnedGroup {
        pid,
        birth: birth(pid).unwrap(),
        child: Some(child),
    };
    journal["child"] = json!({"pid":pid,"birth":[0,0]});
    journal["reaped"] = json!(false);
    journal["finished_ms"] = Value::Null;
    journal["status"] = json!("running");
    journal["exit_code"] = Value::Null;
    std::fs::write(&path, serde_json::to_vec(&journal).unwrap()).unwrap();
    db(&w.d)
        .execute(
            "UPDATE swarm_verifications SET status='running',native_receipt=NULL,
        exit_code=NULL,finished_ms=NULL WHERE run_id=?1 AND request_id='unknown-exit'",
            [&run],
        )
        .unwrap();
    w.d.spawn();
    let result = ok(&w, &token, "swarm_verify", request);
    assert_eq!(result["status"], "reconciliation_required", "{result}");
    assert_eq!(result["reconciliation_required"], true);
    assert!(result["stderr"]
        .as_str()
        .unwrap()
        .contains("unmatched/reused"));
    assert_eq!(
        birth(pid),
        Some(cleanup.birth),
        "unrelated process was signalled"
    );
    denied(
        &w,
        &token,
        command("second", &["/usr/bin/true"], 10_000),
        "requires reconciliation",
    );
    assert_eq!(completion(&w, &token)["is_error"], true);
    w.d.call("swarm.stop", json!({"run_id":run}));
    assert_eq!(
        w.d.call("swarm.get", json!({"id":run}))["status"],
        "stopping"
    );
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_verifications WHERE run_id=?1 AND status='running'",
            &run
        ),
        1
    );
    drop(cleanup);
    assert_eq!(
        wait_check(&w, &run, "unknown-exit")["status"],
        "interrupted"
    );
}

#[test]
fn native_checks_run_dependency_free_node_npm_python_and_cargo_subprocesses() {
    let (w,run,token,_) = prepared(&[
        ("package.json",r#"{"scripts":{"test":"node check.js"}}"#),
        ("check.js","const c=require('child_process'); if(c.execFileSync('/bin/cat',['a.txt']).toString().trim()!=='new A')process.exit(3);\n"),
        ("check.py","import subprocess\nassert subprocess.check_output(['/bin/cat', 'a.txt']).strip() == b'new A'\n"),
        ("Cargo.toml","[package]\nname='swarm-check-fixture'\nversion='0.1.0'\nedition='2021'\n"),
        ("src/lib.rs","#[test] fn integrated() { assert_eq!(std::fs::read_to_string(\"a.txt\").unwrap().trim(), \"new A\"); }\n"),
    ]);
    for (id, args) in [
        ("node", vec!["node", "check.js"]),
        (
            "npm",
            vec!["npm", "test", "--offline", "--ignore-scripts=false"],
        ),
        ("python", vec!["python3", "check.py"]),
        ("cargo", vec!["cargo", "test", "--offline"]),
    ] {
        ok(&w, &token, "swarm_verify", command(id, &args, 30_000));
        let result = wait_check(&w, &run, id);
        assert_eq!(result["status"], "passed", "{id}: {result}");
    }
    w.d.call("swarm.stop", json!({"run_id":run}));
}

/// One scripted Codex app-server process exercises the normal director tools.
/// The patch is a real diff from its isolated workspace and the check runs on
/// the resulting integration commit. No worker or second booking is needed.
#[test]
fn codex_director_integrates_and_verifies_serial_work_in_its_only_slot() {
    let w = world(&[
        ("OVERSEER_SWARM_FIXTURE_API", "0"),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "FIXTURE_MODE,FIXTURE_TURN_DELAY_MS",
        ),
        ("FIXTURE_MODE", "managed-models"),
        ("FIXTURE_TURN_DELAY_MS", "45000"),
    ]);
    w.d.call("agents.limit.set", json!({"max_active":1}));
    w.d.call(
        "swarm.policy.set",
        json!({"scope":"application","allowed_targets":["system-codex"]}),
    );
    let original = fingerprint(&w.checkout);
    let mut params = start_params(&w, "isolated");
    params["objective"] = json!("Change a.txt to done and verify the result.");
    params["director"] = json!({"harness":"codex","profile_id":"system-codex",
        "model":"gpt-5.6-luna","effort":"low","permission_mode":"workspace-write"});
    let preview = w.d.call("swarm.start", params.clone());
    params["request_id"] = json!("serial-codex");
    params["confirm_readback_sha256"] = preview["readback_sha256"].clone();
    let started = w.d.call("swarm.start", params);
    assert_eq!(started["director"]["status"], "launched", "{started}");
    let director = started["director"]["overseer_run_id"].as_str().unwrap();
    let run = started["run"]["id"].as_str().unwrap();
    let running = w.d.wait_status(director, |status| status == "running", 15);
    assert_eq!(running["harness"], "codex-app");
    let token = member_token(&w.d, director);
    ok(
        &w,
        &token,
        "swarm_plan",
        json!({"jobs":[
            {"id":"a","title":"Edit a.txt","acceptance":"Verified patch","deps":[]}
        ]}),
    );
    let claim = ok(&w, &token, "swarm_work_here", json!({"job_id":"a"}));
    assert_eq!(claim["status"], "admitted", "{claim}");
    assert_eq!(claim["executor_run_id"], director);
    assert_eq!(active(&w.d), 1);
    let path: String = db(&w.d)
        .query_row(
            "SELECT w.path FROM runs r JOIN workspaces w ON w.id=r.workspace_id WHERE r.id=?1",
            [director],
            |row| row.get(0),
        )
        .unwrap();
    let workspace = Path::new(&path);
    assert_ne!(workspace, w.checkout);
    std::fs::write(workspace.join("a.txt"), "done\n").unwrap();
    let diff = git(
        workspace,
        &["diff", "--binary", "--no-ext-diff", "--", "a.txt"],
    ) + "\n";
    let result = ok(
        &w,
        &token,
        "swarm_result_here",
        json!({"job_id":"a","summary":"Ready",
        "evidence":[{"id":"a-patch","kind":"patch","content":diff}]}),
    );
    assert_eq!(result["status"], "submitted", "{result}");
    ok(
        &w,
        &token,
        "swarm_decide",
        json!({"job_id":"a","decision":"accept","evidence":["a-patch"]}),
    );
    let integrated = ok(
        &w,
        &token,
        "swarm_integrate",
        json!({"job_id":"a","artifact_id":"a-patch"}),
    );
    drain(&w, &token, run);
    let check = command("check", &["/usr/bin/grep", "-qx", "done", "a.txt"], 10_000);
    let started = ok(&w, &token, "swarm_verify", check);
    assert_eq!(started["commit"], integrated["commit"]);
    let checked = wait_check(&w, run, "check");
    assert_eq!(checked["status"], "passed", "{checked}");
    let done = completion(&w, &token);
    assert_eq!(done["status"], "completed", "{done}");
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_attempts WHERE run_id=?1 AND executor='director'",
            run
        ),
        1
    );
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_attempts WHERE run_id=?1",
            run
        ),
        1
    );
    assert_eq!(fingerprint(&w.checkout), original);
    end_run(&w.d, director);
}
