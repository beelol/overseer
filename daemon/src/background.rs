//! Visible background agents (AC-45). Agents and the daemon keep running after VS Code closes,
//! but never silently: when the last VS Code window disconnects while runs are active, the
//! daemon posts an OS notification naming them and how to stop them. `stop_all` interrupts
//! every active run, forces any process that does not exit, and lets the daemon exit.

use crate::daemon::{now, Daemon, ACTIVE};
use crate::shim;
use crate::store::Run;
use anyhow::Result;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// Grace period before notifying, so a window reload (disconnect then reconnect) stays quiet.
fn grace() -> Duration {
    let ms = std::env::var("OVERSEER_BACKGROUND_NOTICE_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(15_000u64);
    Duration::from_millis(ms)
}

impl Daemon {
    pub fn active_roots(&self) -> Result<Vec<Run>> {
        Ok(self.store.lock().unwrap().runs()?.into_iter().filter(|r|
            (r.parent_run_id.is_none() || r.relation_source.as_deref() == Some("managed-continuation"))
                && ACTIVE.contains(&r.status.as_str())).collect())
    }

    pub fn ui_connected(&self) {
        if self.ui_clients.fetch_add(1, Ordering::SeqCst) == 0 {
            self.ui_session.lock().unwrap().0 = Some(Instant::now());
        }
        self.ui_epoch.fetch_add(1, Ordering::SeqCst);
    }

    /// Called when a VS Code connection closes. Schedules the background notice if it was the last.
    pub fn ui_disconnected(self: &Arc<Self>) {
        let left = self.ui_clients.fetch_sub(1, Ordering::SeqCst).saturating_sub(1);
        let epoch = self.ui_epoch.fetch_add(1, Ordering::SeqCst) + 1;
        if left > 0 {
            return;
        }
        {
            // A window that stayed open past the grace period was a real session: its quit may
            // notify again about the same agents. A shorter visit does not repeat the last notice.
            let mut session = self.ui_session.lock().unwrap();
            if session.0.take().is_some_and(|since| since.elapsed() >= grace()) {
                session.1 = None;
            }
        }
        let daemon = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(grace()).await;
            if daemon.ui_clients.load(Ordering::SeqCst) > 0 || daemon.ui_epoch.load(Ordering::SeqCst) != epoch {
                return;
            }
            if let Err(e) = daemon.background_notice_once() {
                crate::log(&format!("background notice failed: {e}"));
            }
        });
    }

    /// One notice per quit: skipped when the previous notice named the same agents and no VS Code
    /// session happened since.
    fn background_notice_once(&self) -> Result<Option<Value>> {
        let mut ids: Vec<String> = self.active_roots()?.into_iter().map(|r| r.id).collect();
        {
            let store = self.store.lock().unwrap();
            let mut stmt = store.conn.prepare("SELECT id FROM swarm_runs WHERE status IN
                ('planning','running','paused','stalled','draining','stopping')")?;
            ids.extend(stmt.query_map([], |row| row.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?.into_iter().map(|id| format!("swarm:{id}")));
        }
        ids.sort();
        if !ids.is_empty() && self.ui_session.lock().unwrap().1.as_ref() == Some(&ids) {
            crate::log("last VS Code window closed again; these agents were already announced, no notice");
            return Ok(None);
        }
        let sent = self.background_notice()?;
        if sent.is_some() {
            self.ui_session.lock().unwrap().1 = Some(ids);
        }
        Ok(sent)
    }

    /// Posts the "agents still running" notification if anything is active. Returns what was sent.
    pub fn background_notice(&self) -> Result<Option<Value>> {
        let runs = self.active_roots()?;
        let (mut swarms, linked) = {
            let store = self.store.lock().unwrap();
            let mut active = store.conn.prepare(
                "SELECT id,category,status FROM swarm_runs WHERE status IN
                 ('planning','running','paused','stalled','draining','stopping')",
            )?;
            let rows = active.query_map([], |row| Ok((row.get::<_, String>(0)?,
                row.get::<_, String>(1)?, row.get::<_, String>(2)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let swarms: BTreeMap<String, (String, String, Vec<String>)> = rows.into_iter()
                .map(|(id, category, status)| (id, (category, status, Vec::new()))).collect();
            let mut stmt = store.conn.prepare(
                "SELECT l.overseer_run_id,s.id,s.category,s.status FROM swarm_worker_launches l
                 JOIN swarm_runs s ON s.id=l.run_id WHERE l.overseer_run_id IS NOT NULL",
            )?;
            let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?,
                row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, String>(3)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let linked: HashMap<String, (String, String, String)> = rows.into_iter()
                .map(|(worker, id, category, status)| (worker, (id, category, status))).collect();
            (swarms, linked)
        };
        if runs.is_empty() && swarms.is_empty() {
            crate::log("last VS Code window closed; no active agents, no notice");
            return Ok(None);
        }
        let mut ordinary = Vec::new();
        for run in &runs {
            if let Some((id, category, status)) = linked.get(&run.id) {
                let entry = swarms.entry(id.clone()).or_insert_with(||
                    (category.clone(), status.clone(), Vec::new()));
                entry.2.push(run.id.clone());
            } else {
                ordinary.push(run);
            }
        }
        let mut names: Vec<String> = swarms.values().map(|(category, _, workers)| format!(
            "Swarm {} ({} active worker{})", category.chars().take(40).collect::<String>(),
            workers.len(), if workers.len() == 1 { "" } else { "s" }
        )).collect();
        names.extend(ordinary.iter().map(|r| format!("{}: {}", r.harness, r.title.chars().take(40).collect::<String>())));
        let title = match (swarms.len(), ordinary.len()) {
            (0, n) => format!("Overseer: {n} agent{} still running", if n == 1 { "" } else { "s" }),
            (n, 0) => format!("Overseer: {n} swarm{} still active", if n == 1 { "" } else { "s" }),
            (s, a) => format!("Overseer: {s} swarm{} and {a} agent{} still active",
                if s == 1 { "" } else { "s" }, if a == 1 { "" } else { "s" }),
        };
        let body = if swarms.is_empty() {
            format!("{}. They keep running with VS Code closed. Reopen VS Code to watch them, or run \u{201c}Overseer: Stop Agents and Daemon\u{201d}.", names.join("; "))
        } else {
            format!("{}. Overseer keeps this work active with VS Code closed. Reopen VS Code to watch it, or run \u{201c}Overseer: Stop Agents and Daemon\u{201d}.", names.join("; "))
        };
        let via = notify(self, &title, &body);
        crate::log(&format!("background notice ({via}): {title} — {body}"));
        let payload = json!({"title": title, "body": body,
            "swarms": swarms.into_iter().map(|(id, (category, status, worker_run_ids))| json!({
                "id":id,"category":category,"status":status,"active_workers":worker_run_ids.len(),
                "worker_run_ids":worker_run_ids})).collect::<Vec<_>>(),
            "runs": runs.iter().map(|r| json!({"id": r.id, "harness": r.harness, "title": r.title, "status": r.status})).collect::<Vec<_>>(), "delivered_via": via});
        self.emit(None, None, "background_notice", "daemon", "exact", payload.clone())?;
        Ok(Some(payload))
    }

    /// Interrupts every active agent and leaves the daemon running (what a phone may do; stopping
    /// the daemon itself stays on the Mac).
    pub fn stop_all_runs(self: &Arc<Self>) -> Result<Value> {
        let mut interrupted = Vec::new();
        let mut failed = Vec::new();
        for run in self.active_roots()? {
            match self.interrupt(&run.id) {
                Ok(_) => interrupted.push(run.id),
                Err(e) => failed.push(json!({"run_id": run.id, "message": crate::server::shown_error(&e)})),
            }
        }
        Ok(json!({"interrupted": interrupted, "failed": failed}))
    }

    /// The repositories Overseer has used: where a phone may start an agent.
    pub fn known_repos(&self) -> Result<Value> {
        let store = self.store.lock().unwrap();
        let mut seen: Vec<(String, i64)> = Vec::new();
        for task in store.tasks()? {
            match seen.iter_mut().find(|(root, _)| *root == task.repo_root) {
                Some(entry) => entry.1 = entry.1.max(task.created_ms),
                None => seen.push((task.repo_root.clone(), task.created_ms)),
            }
        }
        seen.sort_by_key(|(_, last)| std::cmp::Reverse(*last));
        let repos: Vec<Value> = seen
            .into_iter()
            .map(|(root, last)| {
                let path = std::path::Path::new(&root);
                json!({"root": root, "name": path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(), "last_used_ms": last, "exists": path.is_dir(),
                       "branch": crate::git::head_branch(path), "default_branch": crate::git::default_branch(path)})
            })
            .collect();
        Ok(json!({"repos": repos}))
    }

    pub fn repo_is_known(&self, path: &str) -> Result<bool> {
        if path.is_empty() {
            return Ok(false);
        }
        let Ok(root) = crate::git::main_repo(std::path::Path::new(path)) else { return Ok(false) };
        let root = root.to_string_lossy().to_string();
        Ok(self.store.lock().unwrap().tasks()?.iter().any(|t| t.repo_root == root))
    }

    /// Interrupts every active run, waits for their processes, forces stragglers, and reports.
    /// The caller exits the daemon afterwards.
    pub fn stop_all(self: &Arc<Self>) -> Result<Value> {
        // Commit the Swarm control transition before interrupting processes. A category
        // may have queued work but no Overseer run yet, so active_roots alone misses it.
        // Keep the launch lock through this transition so an admitted worker cannot
        // start between the snapshot and Stop.
        let swarms = {
            let _serial = self.swarm_launch_lock.lock().unwrap();
            let rows = {
                let store = self.store.lock().unwrap();
                let mut stmt = store.conn.prepare(
                    "SELECT id,generation,revision FROM swarm_runs
                     WHERE status IN ('planning','running','paused','stalled','draining','stopping')
                     ORDER BY id",
                )?;
                let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?)))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                rows
            };
            for (id, generation, revision) in &rows {
                crate::swarm::stop(&mut self.store.lock().unwrap(),
                    &json!({"run_id":id,"generation":generation,"revision":revision}))?;
            }
            rows.into_iter().map(|(id, _, _)| id).collect::<Vec<_>>()
        };
        for run in &swarms {
            if let Err(error) = crate::swarm::interrupt_workers(self, run) {
                crate::log(&format!("stop_all: swarm interrupt {run} failed: {error}"));
            }
        }
        let runs = self.active_roots()?;
        let mut interrupted = Vec::new();
        for run in &runs {
            match self.interrupt(&run.id) {
                Ok(_) => interrupted.push(run.id.clone()),
                Err(e) => crate::log(&format!("stop_all: interrupt {} failed: {e}", run.id)),
            }
        }
        let alive = |run: &Run| {
            if self.control_socket(run).ok().is_some_and(|s| shim::control(&s, &json!({"op": "ping"})).is_ok()) {
                return true;
            }
            let dir = self.store.lock().unwrap().run_process(&run.id).ok().flatten()
                .map(|(dir, _, _)| std::path::PathBuf::from(dir));
            let Some(dir) = dir else { return false };
            if dir.join("exit.json").exists() { return false }
            std::fs::read(dir.join("shim.json")).ok()
                .and_then(|bytes| serde_json::from_slice::<shim::ShimInfo>(&bytes).ok())
                .is_some_and(|info| crate::daemon::pid_alive(info.shim_pid)
                    || crate::daemon::pid_alive(info.child_pid))
        };
        let wait = |secs: u64| {
            let end = Instant::now() + Duration::from_secs(secs);
            while Instant::now() < end && runs.iter().any(|r| alive(r)) {
                std::thread::sleep(Duration::from_millis(200));
            }
        };
        wait(8);
        let mut forced = Vec::new();
        for (sig, secs) in [(libc::SIGTERM, 3), (libc::SIGKILL, 2)] {
            let left: Vec<&Run> = runs.iter().filter(|r| alive(r)).collect();
            if left.is_empty() {
                break;
            }
            for run in left {
                if let Ok(sock) = self.control_socket(run) {
                    let _ = shim::control(&sock, &json!({"op": "signal", "sig": sig}));
                }
                if !forced.contains(&run.id) {
                    forced.push(run.id.clone());
                }
            }
            wait(secs);
        }
        let remaining: Vec<String> = runs.iter().filter(|r| alive(r)).map(|r| r.id.clone()).collect();
        for run in &runs {
            // A recorded process is reconciled from its exit record on restart. A
            // missing or unreachable control socket is not proof that it exited.
            let store = self.store.lock().unwrap();
            let status = store.run(&run.id).ok().flatten().map(|r| r.status).unwrap_or_default();
            if ACTIVE.contains(&status.as_str()) && store.run_process(&run.id)?.is_none() {
                store.conn.execute("UPDATE runs SET status='interrupted', exit_reason=COALESCE(exit_reason, 'stopped with the daemon'), ended_ms=COALESCE(ended_ms, ?2) WHERE id=?1", rusqlite::params![run.id, now()])?;
            }
        }
        let result = json!({"stopped": runs.iter().map(|r| r.id.clone()).collect::<Vec<_>>(), "swarms": swarms, "interrupted": interrupted, "forced": forced, "remaining": remaining});
        self.emit(None, None, "daemon_stopping", "user", "exact", result.clone())?;
        crate::log(&format!("stop_all: {result}"));
        Ok(result)
    }
}

/// The bundled notifier app (a `.app` directory): `OVERSEER_NOTIFIER_APP`, else
/// `Overseer Notifier.app` next to this daemon binary (the extension's `bin/`).
fn notifier_app() -> Option<std::path::PathBuf> {
    let app = std::env::var_os("OVERSEER_NOTIFIER_APP").map(std::path::PathBuf::from).or_else(|| {
        std::env::current_exe().ok().and_then(|e| e.parent().map(|d| d.join("Overseer Notifier.app")))
    })?;
    app.join("Contents/MacOS/notifier").is_file().then_some(app)
}

/// Overseer Dev's notifier (extension/notifier/build.js --variant dev).
pub const DEV_NOTIFIER_ID: &str = "com.beelol.overseer.notifier.dev";

/// Whether a notifier bundle is Overseer Dev's copy (its Info.plist names the dev bundle id).
fn is_dev_notifier(app: &std::path::Path) -> bool {
    std::fs::read_to_string(app.join("Contents/Info.plist")).is_ok_and(|p| p.contains(&format!("<string>{DEV_NOTIFIER_ID}</string>")))
}

/// Why this daemon may not use this notifier, or `None`: a dev daemon posts only through Overseer
/// Dev's own notifier (its name, its switch in Notifications, clicks open Overseer Dev), and no
/// other daemon ever posts through that one.
fn notifier_refusal(app: &std::path::Path, dev: bool) -> Option<&'static str> {
    match (dev, is_dev_notifier(app)) {
        (true, false) => Some("not Overseer Dev's notifier"),
        (false, true) => Some("Overseer Dev's notifier, not this daemon's"),
        _ => None,
    }
}

/// A dev daemon has a real notifier only when it was given Overseer Dev's (`scripts/dev up
/// --notifier`, which `just dev` uses); every other dev daemon writes its notifications.log.
pub fn dev_notifier_given() -> bool {
    crate::paths::instance().is_some() && std::env::var_os("OVERSEER_NOTIFIER_APP").is_some_and(|a| !a.is_empty())
}

/// Registers the bundled notifier with LaunchServices once per daemon, so an updated helper's
/// icon replaces the one macOS cached from an older build (AC-179). Best effort.
fn register_notifier(app: &std::path::Path) {
    // A dev instance never touches the installed notifier's registration (AC-212).
    if crate::paths::instance().is_some() {
        return;
    }
    static DONE: std::sync::OnceLock<()> = std::sync::OnceLock::new();
    DONE.get_or_init(|| {
        let lsregister = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
        let _ = std::process::Command::new(lsregister).arg("-f").arg(app)
            .stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status();
    });
}

/// Runs the notifier and returns its outcome code (0 posted, 3 denied, 5 no answer, other: failed).
/// macOS only lets an app use notifications when LaunchServices launched it, so it is started
/// with `open -n -W` and reports through a result file. Tests with fake helpers set
/// `OVERSEER_TEST_NOTIFIER_DIRECT` to execute the fake directly instead.
fn run_notifier(app: &std::path::Path, title: &str, body: &str, open: &str, thread: Option<&str>, tui: Option<&str>) -> Result<i32, String> {
    let mut args = vec!["--title", title, "--body", body, "--open", open];
    if let Some(thread) = thread {
        args.extend(["--thread", thread]);
    }
    if let Some(tui) = tui {
        args.extend(["--tui", tui]);
    }
    if crate::test_hooks::var_os("OVERSEER_TEST_NOTIFIER_DIRECT").is_some() {
        return std::process::Command::new(app.join("Contents/MacOS/notifier")).args(args).output().map(|o| o.status.code().unwrap_or(-1)).map_err(|e| e.to_string());
    }
    register_notifier(app);
    let result = crate::paths::runtime_dir().join(format!("notify-{}.result", std::process::id()));
    let _ = std::fs::remove_file(&result);
    let status = std::process::Command::new("/usr/bin/open").arg("-n").arg("-W").arg(app).arg("--args").args(args).arg("--result").arg(&result).status().map_err(|e| e.to_string())?;
    let text = std::fs::read_to_string(&result).unwrap_or_default();
    let _ = std::fs::remove_file(&result);
    if !status.success() {
        return Err(format!("open exited {:?}", status.code()));
    }
    text.split_whitespace().next().and_then(|c| c.parse().ok()).ok_or_else(|| "no result reported".to_string())
}

/// Sends the OS notification and says how it was delivered.
/// - `OVERSEER_NOTIFY_COMMAND` (an executable taking title and body, then the click's URL) replaces
///   everything (tests, and a dev daemon's notifications.log).
/// - macOS: the bundled Overseer notifier app (shows as Overseer; a click opens the Overseer view).
///   If it is missing, denied, or gets no answer to the first permission prompt, fall back to
///   `osascript` (shows as Script Editor), or to `OVERSEER_NOTIFY_FALLBACK` in tests.
///   A dev daemon uses only Overseer Dev's notifier (shows as Overseer Dev; a click opens Overseer
///   Dev) and never falls back.
pub fn notify(daemon: &Daemon, title: &str, body: &str) -> String {
    let url = format!("{}://beelol.overseer/open-center", crate::client_preferences::host_scheme(daemon));
    notify_with(title, body, &url, None)
}

/// The command that replaces the OS notification, when one is set (tests, dev daemons).
pub fn notify_command() -> Option<String> {
    std::env::var("OVERSEER_NOTIFY_COMMAND").ok().filter(|c| !c.is_empty())
}

/// [`notify`] with the URL a click opens and the thread it is grouped under (one per agent, AC-240).
pub fn notify_with(title: &str, body: &str, open: &str, thread: Option<&str>) -> String {
    notify_agent(title, body, open, thread, None)
}

/// [`notify_with`] and, for an agent, the shell command that opens the TUI on it: what a click
/// does when VS Code is closed (AC-240). A notify command gets it as its fourth argument.
pub fn notify_agent(title: &str, body: &str, open: &str, thread: Option<&str>, tui: Option<&str>) -> String {
    if let Some(cmd) = notify_command() {
        let mut command = std::process::Command::new(&cmd);
        command.arg(title).arg(body).arg(open);
        if let Some(tui) = tui {
            command.arg(tui);
        }
        let ok = command.status().map(|s| s.success()).unwrap_or(false);
        return format!("{cmd} ({})", if ok { "ok" } else { "failed" });
    }
    #[cfg(target_os = "macos")]
    {
        let dev = crate::paths::instance().is_some();
        let mut note = String::new();
        match notifier_app() {
            Some(app) if notifier_refusal(&app, dev).is_some() => note = format!("overseer-notifier ({}); ", notifier_refusal(&app, dev).unwrap_or_default()),
            Some(app) => match run_notifier(&app, title, body, open, thread, tui) {
                Ok(0) => return "overseer-notifier (ok)".into(),
                Ok(3) => note = "overseer-notifier (denied); ".into(),
                Ok(5) => note = "overseer-notifier (permission not answered yet); ".into(),
                Ok(code) => note = format!("overseer-notifier (failed, exit {code}); "),
                Err(e) => note = format!("overseer-notifier (could not start: {e}); "),
            },
            None => note = "overseer-notifier (not installed); ".into(),
        }
        // A dev daemon never falls back to osascript: that banner would be Script Editor's, not
        // marked Dev, and a click would not open Overseer Dev.
        if dev {
            return format!("{note}not posted (a dev daemon never falls back to osascript)");
        }
        if let Ok(cmd) = std::env::var("OVERSEER_NOTIFY_FALLBACK") {
            let ok = std::process::Command::new(&cmd).arg(title).arg(body).status().map(|s| s.success()).unwrap_or(false);
            return format!("{note}fell back to {cmd} ({})", if ok { "ok" } else { "failed" });
        }
        let quote = |s: &str| format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""));
        let script = format!("display notification {} with title {}", quote(body), quote(title));
        let ok = std::process::Command::new("/usr/bin/osascript").arg("-e").arg(script).status().map(|s| s.success()).unwrap_or(false);
        format!("{note}fell back to osascript ({})", if ok { "ok" } else { "failed" })
    }
    #[cfg(not(target_os = "macos"))]
    {
        let ok = std::process::Command::new("notify-send").arg(title).arg(body).status().map(|s| s.success()).unwrap_or(false);
        format!("notify-send ({})", if ok { "ok" } else { "failed" })
    }
}

#[cfg(all(test, target_os = "macos"))]
mod notifier_tests {
    use super::*;
    fn app(dir: &std::path::Path, id: &str) -> std::path::PathBuf {
        let app = dir.join(format!("{id}.app"));
        std::fs::create_dir_all(app.join("Contents")).unwrap();
        std::fs::write(app.join("Contents/Info.plist"), format!("<dict><key>CFBundleIdentifier</key><string>{id}</string></dict>")).unwrap();
        app
    }
    #[test]
    fn a_dev_daemon_posts_only_through_overseer_devs_notifier_and_no_other_daemon_does() {
        let dir = std::env::temp_dir().join(format!("ovs-notifier-refusal-{}", std::process::id()));
        let (prod, dev) = (app(&dir, "com.beelol.overseer.notifier"), app(&dir, DEV_NOTIFIER_ID));
        assert_eq!(notifier_refusal(&dev, true), None);
        assert_eq!(notifier_refusal(&prod, false), None);
        assert!(notifier_refusal(&prod, true).is_some(), "a dev daemon refuses production's notifier");
        assert!(notifier_refusal(&dir.join("missing.app"), true).is_some(), "and one without an Info.plist");
        assert!(notifier_refusal(&dev, false).is_some(), "production and tests refuse Overseer Dev's");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
