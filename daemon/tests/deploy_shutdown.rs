//! Real private daemon/Git/generic process; no provider or owner instance.
mod common;
use common::*;
use serde_json::{json, Value};
use std::{io::{BufRead, BufReader, Write}, os::unix::net::UnixStream, time::{Duration, Instant}};
struct ResetRun { db: std::path::PathBuf, run: String }
impl Drop for ResetRun {
    fn drop(&mut self) { if let Ok(db)=rusqlite::Connection::open(&self.db) {
        let _=db.execute("DELETE FROM run_roles WHERE run_id=?1",[&self.run]);
        let _=db.execute("UPDATE runs SET status='running' WHERE id=?1 AND ended_ms IS NULL AND status IN ('unknown','disconnected')",[&self.run]);
    }}
}
fn request(d:&Daemon, method:&str, params:Value)->Value {
    serde_json::from_str(&d.raw(format!("{}\n",json!({"id":1,"method":method,"params":params})).as_bytes())).unwrap()
}
fn wait_exit(d:&mut Daemon) {
    let until=Instant::now()+Duration::from_secs(3);
    loop { if let Some(status)=d.child.as_mut().unwrap().try_wait().unwrap() {assert!(status.success());return;} assert!(Instant::now()<until,"conditional shutdown did not exit");std::thread::sleep(Duration::from_millis(10)); }
}
#[test]
fn deployment_activity_includes_overseer_and_unsettled_unknown_work() {
    for role in ["overseer","unknown","disconnected"] {
        let d=Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED","1")]);let t=tmp();let r=repo(&t.path().join("repo"));
        let id=run_id(&d.generic(&r,"worktree","/bin/sh",&["-c","sleep 30"]));
        let _reset=ResetRun {db:d.home.path().join("overseer.sqlite"),run:id.clone()};
        let db=rusqlite::Connection::open(&_reset.db).unwrap();
        let until=Instant::now()+Duration::from_secs(5);
        while d.run(&id)["status"]!="running" {assert!(Instant::now()<until);std::thread::sleep(Duration::from_millis(10));}
        if role=="overseer" {db.execute("INSERT INTO run_roles(run_id,role) VALUES(?1,'overseer')",[&id]).unwrap();}
        else {db.execute("UPDATE runs SET status=?2,ended_ms=NULL WHERE id=?1",rusqlite::params![id,role]).unwrap();}
        assert!(d.call("run.active",json!({})).as_array().unwrap().is_empty(),"legacy agent list stays unchanged");
        let mut lease=Lease::new(&d);assert_eq!(lease.call("daemon.deploy.prepare",json!({}))["error"]["code"],"production_busy");
        let active=d.call("run.active",json!({"for_deploy":true}));assert!(active.as_array().unwrap().iter().any(|run|run["id"]==id),"deployment must not overlook {role}");
    }
}
struct Lease { stream: BufReader<UnixStream>, id: u64 }
impl Lease {
    fn new(d: &Daemon) -> Self {
        let stream = UnixStream::connect(d.socket()).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        Self {stream: BufReader::new(stream), id:0}
    }
    fn call(&mut self, method: &str, params: Value) -> Value {
        self.id+=1;
        writeln!(self.stream.get_mut(), "{}", json!({"id":self.id,"method":method,"params":params})).unwrap();
        let mut line=String::new(); self.stream.read_line(&mut line).unwrap(); serde_json::from_str(&line).unwrap()
    }
    fn disconnect(mut self) {
        self.stream.get_mut().shutdown(std::net::Shutdown::Write).unwrap();
        let mut line=String::new(); assert_eq!(self.stream.read_line(&mut line).unwrap(),0);
    }
}
#[test]
fn busy_prepare_keeps_live_work_and_the_daemon_running() {
    let mut d=Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED","1")]);let t=tmp();let r=repo(&t.path().join("repo"));
    let id=run_id(&d.generic(&r,"worktree","/bin/sh",&["-c","sleep 30"]));let pid=d.call("hello",json!({}))["pid"].clone();
    let mut lease=Lease::new(&d);
    let reply=lease.call("daemon.deploy.prepare",json!({}));assert_eq!(reply["error"]["code"],"production_busy","{reply}");
    std::thread::sleep(Duration::from_millis(180));assert_eq!(d.call("hello",json!({}))["pid"],pid);assert!(d.child.as_mut().unwrap().try_wait().unwrap().is_none());
    d.call("run.interrupt",json!({"run_id":id}));d.wait_done(&id,10);
    assert_eq!(lease.call("daemon.deploy.prepare",json!({}))["result"]["ok"],true);
    assert_eq!(lease.call("daemon.deploy.commit",json!({}))["result"]["ok"],true);wait_exit(&mut d);
}
#[test]
fn lease_blocks_late_work_and_cancel_reopens_admission() {
    let d=Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED","1")]);let t=tmp();let r=repo(&t.path().join("repo"));let witness=t.path().join("late-work");
    assert_eq!(d.call("hello",json!({}))["features"]["deploy_lease"],true);
    let settings_before=d.call("settings.get",json!({}));
    let mut lease=Lease::new(&d);
    assert_eq!(lease.call("daemon.deploy.prepare",json!({}))["result"]["ok"],true);
    // A replacement renders its composer while this exact persistent lease
    // remains held. Snapshot reads must succeed; every settings/run write stays
    // closed until the owner cancels, not merely until the app process exists.
    assert_eq!(d.call("settings.get",json!({})),settings_before);
    for method in ["settings.set","settings.account.set","profile.create"] {
        let reply=request(&d,method,json!({"values":{"enabled":false}}));
        assert_eq!(reply["error"]["code"],"deployment_in_progress","{method}: {reply}");
    }
    assert_eq!(d.call("settings.get",json!({})),settings_before,"blocked writes cannot mutate the snapshot");
    let params=json!({"repo":r,"harness":"generic","program":"/usr/bin/touch","args":[witness],"workspace_mode":"worktree","prompt":""});
    let reply=request(&d,"task.create",params.clone());assert_eq!(reply["error"]["code"],"deployment_in_progress","{reply}");assert!(!witness.exists());
    let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();let tasks:i64=db.query_row("SELECT count(*) FROM tasks",[],|row|row.get(0)).unwrap();assert_eq!(tasks,0);
    let mut other=Lease::new(&d);
    for method in ["daemon.deploy.commit","daemon.deploy.cancel"] {let reply=other.call(method,json!({}));assert_eq!(reply["error"]["code"],"lease_not_owned","{reply}");}
    assert_eq!(lease.call("daemon.deploy.cancel",json!({}))["result"]["ok"],true);
    let run=d.call("task.create",params);let id=run_id(&run);d.wait_done(&id,10);assert!(witness.exists());
}
#[test]
fn disconnect_releases_prepared_and_inflight_lease() {
    let d=Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED","1")]);
    let mut lease=Lease::new(&d);assert_eq!(lease.call("daemon.deploy.prepare",json!({}))["result"]["ok"],true);lease.disconnect();
    // EOF immediately after request must not strand a queued prepare.
    let mut queued=Lease::new(&d);writeln!(queued.stream.get_mut(),"{}",json!({"id":77,"method":"daemon.deploy.prepare","params":{}})).unwrap();
    queued.stream.get_mut().shutdown(std::net::Shutdown::Write).unwrap();
    loop {let mut line=String::new();if queued.stream.read_line(&mut line).unwrap()==0 {break;}}
    let mut next=Lease::new(&d);let reply=next.call("daemon.deploy.prepare",json!({}));assert_eq!(reply["result"]["ok"],true,"{reply}");
    next.disconnect();
    let t=tmp();let r=repo(&t.path().join("repo"));let id=run_id(&d.generic(&r,"worktree","/usr/bin/true",&[]));d.wait_done(&id,10);
}
#[test]
fn lease_has_no_force_or_caller_supplied_owner() {
    let d=Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED","1")]);let mut lease=Lease::new(&d);
    for params in [json!({"force":true}),json!({"owner":1})] {let reply=lease.call("daemon.deploy.prepare",params);assert_eq!(reply["error"]["code"],"invalid_params","{reply}");}
    assert!(d.call("hello",json!({}))["pid"].is_number());
}

#[cfg(target_os = "macos")]
#[test]
fn graceful_exit_withdraws_discovery_and_preserves_saved_phone_access() {
    for method in ["daemon.shutdown", "daemon.stop_all", "daemon.deploy.commit"] {
        let instance = format!("dev-mdns-exit-{}", std::process::id());
        let mut daemon = Daemon::start(&[
            ("OVERSEER_INSTANCE", &instance),
            ("OVERSEER_GATEWAY_PORT", "0"),
            ("OVERSEER_GATEWAY_MDNS", "on"),
        ]);
        let enabled = daemon.call("gateway.enable", json!({}));
        let record = format!("inst={instance}");
        assert!(advertised(&record, true), "{method}: the advertisement appears");
        let mut lease = Lease::new(&daemon);
        if method == "daemon.deploy.commit" {
            assert_eq!(lease.call("daemon.deploy.prepare", json!({}))["result"]["ok"], true);
        }
        let reply = lease.call(method, json!({}));
        assert!(reply.get("result").is_some(), "{method}: {reply}");
        wait_exit(&mut daemon);
        assert!(advertised(&record, false), "{method}: the advertisement is withdrawn");

        daemon.spawn();
        let status = daemon.call("gateway.status", json!({}));
        assert_eq!(status["enabled"], true, "{method} changed saved phone access");
        assert_eq!(status["fingerprint"], enabled["fingerprint"]);
        assert_eq!(daemon.call("gateway.disable", json!({}))["enabled"], false);
    }
}

/// Waits up to ten seconds for `_overseer-dev._tcp` to show (or stop showing) `record`.
#[cfg(target_os = "macos")]
fn advertised(record: &str, wanted: bool) -> bool {
    let until = Instant::now() + Duration::from_secs(10);
    while Instant::now() < until {
        let mut browse = std::process::Command::new("/usr/bin/dns-sd").args(["-Z", "_overseer-dev._tcp", "local"])
            .stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).spawn().unwrap();
        std::thread::sleep(Duration::from_millis(1500));
        let _ = browse.kill();
        let out = browse.wait_with_output().unwrap();
        if String::from_utf8_lossy(&out.stdout).contains(record) == wanted { return true; }
    }
    false
}

/// The token Overseer gave the run's current process (its private launch.json).
fn run_token(d: &Daemon, run: &str) -> String {
    let (_, dir) = launch_info(d, run);
    let launch: Value = serde_json::from_slice(&std::fs::read(dir.join("launch.json")).unwrap()).unwrap();
    assert_eq!(launch["env"]["OVERSEER_RUN_ID"], run, "the process is told which run it is");
    launch["env"]["OVERSEER_RUN_TOKEN"].as_str().unwrap().to_string()
}
fn wait_for_file(path: &std::path::Path, secs: u64) {
    let until = Instant::now() + Duration::from_secs(secs);
    while !path.exists() { assert!(Instant::now() < until, "{} never appeared", path.display()); std::thread::sleep(Duration::from_millis(20)); }
}
#[test]
fn a_deploy_asked_for_by_a_run_skips_that_run_only_and_installs_after_its_turn() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let t = tmp(); let r = repo(&t.path().join("repo"));
    let asker = run_id(&d.generic(&r, "worktree", "/bin/sh", &["-c", "sleep 30"]));
    d.wait_status(&asker, |s| s == "running", 10);
    let token = run_token(&d, &asker);
    let active = |params: Value| -> Vec<String> { d.call("run.active", params).as_array().unwrap().iter().map(|r| r["id"].as_str().unwrap().to_string()).collect() };
    // (a) The asking run is left out only with its own process's token.
    assert!(active(json!({"for_deploy": true, "asking_run": asker, "asking_token": token})).is_empty());
    for wrong in [json!({"for_deploy": true}), json!({"for_deploy": true, "asking_run": asker, "asking_token": "0".repeat(32)}),
                  json!({"for_deploy": true, "asking_run": asker})] {
        assert_eq!(active(wrong.clone()), vec![asker.clone()], "{wrong}");
    }
    let refused = request(&d, "daemon.deploy.after_turn", json!({"asking_run": asker, "asking_token": "1".repeat(32), "program": "/usr/bin/touch", "args": []}));
    assert_eq!(refused["error"]["code"], "not_this_run", "{refused}");
    // (b) Another active run is still counted, and holds the install back after the asker's turn.
    let other = run_id(&d.generic(&r, "worktree", "/bin/sh", &["-c", "sleep 30"]));
    d.wait_status(&other, |s| s == "running", 10);
    assert_eq!(active(json!({"for_deploy": true, "asking_run": asker, "asking_token": token})), vec![other.clone()]);
    let witness = t.path().join("installed");
    let scheduled = request(&d, "daemon.deploy.after_turn", json!({"asking_run": asker, "asking_token": token,
        "program": "/usr/bin/touch", "args": [witness], "wait_minutes": 5}));
    assert_eq!(scheduled["result"]["scheduled"], true, "{scheduled}");
    // (c) Only after the asker's turn has ended (and the other run too) is the install started.
    assert!(!witness.exists(), "started before the asking run's turn ended");
    d.call("run.interrupt", json!({"run_id": asker})); d.wait_done(&asker, 10);
    let other_still = d.run(&other); assert_eq!(other_still["status"], "running");
    assert!(!witness.exists(), "started while another run was active");
    d.call("run.interrupt", json!({"run_id": other})); d.wait_done(&other, 10);
    wait_for_file(&witness, 10);
    // Once its run has ended the asker's token schedules nothing: the deploy installs at once.
    let late = request(&d, "daemon.deploy.after_turn", json!({"asking_run": asker, "asking_token": token, "program": "/usr/bin/touch", "args": [t.path().join("late")]}));
    assert_eq!(late["result"]["scheduled"], false, "{late}");
}
