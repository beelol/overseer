mod accounts;
mod account_forget;
mod account_groups;
mod data_removal;
mod run_data;
mod client_preferences;
mod account_booking;
mod successor_admission;
mod account_selection;
mod upper_draw;
mod auto_telemetry;
mod auto_quota;
mod auto_route;
mod route_models;
mod auto_opencode;
mod auto_collect;
mod auto_consumption;
mod auto_fit;
mod auto_select;
mod auto_health;
mod auto_maintenance;
mod auto_mcp;
mod auto_inference;
mod audio;
mod audio_pack;
mod voice_pack;
mod voice_pack_media;
mod audio_classify;
mod audio_triggers;
mod adapters;
mod codex_host;
mod bridge_words;
mod background;
mod notices;
mod broker;
mod claims;
mod continuity;
mod daemon;
mod rewind;
mod harness_sessions;
mod repos;
mod deploy_admission;
mod deploy_after_turn;
mod deploy_startup;
mod device_login;
mod downloads;
mod files;
mod gateway;
mod usage;
mod voice;
mod git;
mod handoff;
mod harness;
mod way_back;
mod local;
mod limit_capture;
mod menubar;
mod commit_message;
mod merge;
mod net;
mod ollama_install;
mod harness_pins;
mod mlx_runtime;
mod opencode_bridge;
mod pi;
mod gemini_bridge;
mod antigravity;
mod overseer;
mod paths;
mod pending_requests;
mod plan;
mod mods;
mod pr;
mod redact;
mod review;
mod server;
mod setup_deadline;
mod shim;
mod stall;
mod steer;
mod store;
mod swarm;
mod sys;
mod test_hooks;
mod worktree_setup;

use std::io::{BufRead, BufReader, Write};

pub fn log(msg: &str) {
    let line = format!("{} [{}] {msg}\n", shim::now_ms(), std::process::id());
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(paths::log_path()) {
        let _ = f.write_all(line.as_bytes());
    }
    if std::env::var_os("OVERSEER_LOG_STDERR").is_some() {
        eprint!("{line}");
    }
}

fn usage() -> ! {
    eprintln!("usage: overseerd serve | overseerd ctl <method> [json-params] | overseerd shim <run-dir> | overseerd auto-mcp <run-id> <capability-file> <socket> | overseerd mcp [--socket <path>] | overseerd version");
    std::process::exit(2);
}

/// Hold an exclusive lock for the daemon's lifetime so only one instance runs.
fn single_instance() -> anyhow::Result<std::fs::File> {
    use std::os::unix::io::AsRawFd;
    let file = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(paths::data_dir().join("overseerd.lock"))?;
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        anyhow::bail!("overseerd is already running");
    }
    Ok(file)
}

/// A dev daemon never opens the standard instance (AC-212): checked before anything is created.
fn dev_guard() {
    if let Err(e) = paths::dev_guard() {
        eprintln!("overseerd: {e}");
        std::process::exit(4);
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if matches!(args.get(1).map(String::as_str), Some("serve" | "socket-path" | "ctl")) {
        dev_guard();
    }
    match args.get(1).map(String::as_str) {
        Some("version") | Some("--version") => {
            // A build that honours OVERSEER_TEST_* says so; a release build never does (test_hooks.rs).
            let hooks = if test_hooks::ENABLED { " test-hooks" } else { "" };
            match server::BUILD {
                Some(build) => println!("overseerd {} (protocol {}, build {build}){hooks}", env!("CARGO_PKG_VERSION"), server::PROTOCOL_VERSION),
                None => println!("overseerd {} (protocol {}){hooks}", env!("CARGO_PKG_VERSION"), server::PROTOCOL_VERSION),
            }
        }
        Some("data-removal") => {
            if let Err(error) = data_removal::cli(&args[2..]) {
                eprintln!("data removal: {error:#}");
                std::process::exit(1);
            }
        }
        Some("run-data") => {
            if let Err(error) = run_data::cli(&args[2..]) {
                eprintln!("run data: {error:#}");
                std::process::exit(1);
            }
        }
        Some("socket-path") => println!("{}", paths::socket_path().display()),
        Some("shim") => {
            let dir = args.get(2).unwrap_or_else(|| usage());
            if let Err(e) = shim::run(dir.into()) {
                eprintln!("shim error: {e:#}");
                std::process::exit(1);
            }
        }
        Some("swarm-verification-child") => {
            let fd = args.get(2).unwrap_or_else(|| usage()).parse().unwrap_or_else(|_| usage());
            let operation = args.get(3).unwrap_or_else(|| usage());
            let digest = args.get(4).unwrap_or_else(|| usage());
            if let Err(error) = swarm::verification_supervisor::child_entry(fd, std::path::Path::new(operation), digest) {
                eprintln!("Swarm verification child error: {error:#}");
                std::process::exit(1);
            }
        }
        Some("swarm-verification-supervisor") => {
            let fd = args.get(2).unwrap_or_else(|| usage()).parse().unwrap_or_else(|_| usage());
            let operation = args.get(3).unwrap_or_else(|| usage());
            let digest = args.get(4).unwrap_or_else(|| usage());
            if let Err(error) = swarm::verification_supervisor::entry(fd, std::path::Path::new(operation), digest) {
                eprintln!("Swarm verification supervisor error: {error:#}");
                std::process::exit(1);
            }
        }
        Some("trail-context-worker") => {
            if let Err(error) = mods::trail::context_worker(&args[2..]) {
                eprintln!("Trail context worker error: {error:#}");
                std::process::exit(1);
            }
        }
        Some("mod-artifact-supervisor") => {
            let fd = args
                .get(2)
                .unwrap_or_else(|| usage())
                .parse()
                .unwrap_or_else(|_| usage());
            if let Err(error) = mods::references::supervisor::entry(fd) {
                eprintln!("Mod supervisor error: {error:#}");
                std::process::exit(1);
            }
        }
        Some("mod-result-hook") => {
            if let Err(error) = mods::transform::hook_main(&args[1..]) {
                eprintln!("Mod result hook error: {error:#}");
                std::process::exit(1);
            }
        }
        // A run's git hook dispatcher (AC-329): git runs it; it never starts or needs a daemon of its own.
        Some("mod-git-hook") => std::process::exit(mods::hooks::git_hook_main(&args[2..])),
        // A mod's lock and fingerprint, for scripts/mod-catalog (recipes RFC). Runs in a throwaway
        // home of its own, never a daemon's.
        Some("mod-lock") => {
            let source = args.get(2).unwrap_or_else(|| usage());
            match mods::library::lock_of(source) {
                Ok(v) => println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default()),
                Err(e) => { eprintln!("mod-lock: {e:#}"); std::process::exit(1); }
            }
        }
        Some("mod-original") => {
            if let Err(error) = mods::transform::original_main(&args[1..]) {
                eprintln!("Mod original retrieval error: {error:#}");
                std::process::exit(1);
            }
        }
        Some("auto-mcp") => {
            let run_id = args.get(2).unwrap_or_else(|| usage());
            let capability = args.get(3).unwrap_or_else(|| usage());
            let socket = args.get(4).unwrap_or_else(|| usage());
            if let Err(error) = auto_mcp::run(run_id, std::path::Path::new(capability), std::path::Path::new(socket)) {
                eprintln!("Auto tool server stopped: {error:#}");
                std::process::exit(1);
            }
        }
        Some("mcp") => {
            if let Err(e) = overseer::mcp::run(&args[2..]) {
                eprintln!("mcp error: {e:#}");
                std::process::exit(1);
            }
        }
        // The bridge between a run's supervisor and `opencode serve` (the opencode-serve harness).
        Some("pi-bridge") => std::process::exit(pi::main(&args[2..])),
        Some("opencode-bridge") => std::process::exit(opencode_bridge::main(&args[2..])),
        // The bridge between a run's supervisor and `gemini --acp` (the gemini harness).
        Some("gemini-bridge") => std::process::exit(gemini_bridge::main(&args[2..])),
        // The bridge between a run's supervisor and `agy acp` (the antigravity harness).
        Some("antigravity-bridge") => std::process::exit(gemini_bridge::main_for(&args[2..], gemini_bridge::Flavor::Antigravity)),
        // One account's Codex app server, and one agent's connection to it (codex_host).
        Some("codex-host") => std::process::exit(codex_host::host_main(&args[2..])),
        Some("codex-attach") => std::process::exit(codex_host::attach_main(&args[2..])),
        Some("serve") => {
            if let Err(e) = paths::ensure_private_dir(&paths::data_dir()) {
                eprintln!("cannot create data dir: {e}");
                std::process::exit(1);
            }
            let startup = match deploy_startup::acquire() {
                Ok(guard) => guard,
                Err(error) => { eprintln!("deployment startup guard: {error:#}"); std::process::exit(3); }
            };
            let _lock = match single_instance() {
                Ok(l) => l,
                Err(e) => {
                    eprintln!("{e}");
                    std::process::exit(3);
                }
            };
            unsafe {
                libc::signal(libc::SIGPIPE, libc::SIG_IGN);
                libc::signal(libc::SIGHUP, libc::SIG_IGN);
            }
            let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("runtime");
            let result: anyhow::Result<()> = rt.block_on(async {
                let d = daemon::Daemon::open()?;
                // Mods v2 observed hooks run on their own worker, off every turn's path.
                mods::hooks::start_observer(&d);
                // OVERSEER_MOD_UPDATES=off skips automatic flagship installs and retries,
                // catalog prefetch and periodic update checks. Installed bindings, hooks
                // and explicit Mods requests (including downloads) still work.
                if std::env::var("OVERSEER_MOD_UPDATES").as_deref() != Ok("off") {
                    mods::library::start_flagship(&d);
                    mods::library::start_update_checks(&d);
                }
                let instance = paths::instance().map(|i| format!(", dev instance {i}")).unwrap_or_default();
                log(&format!("overseerd {} starting, data dir {}{instance}", env!("CARGO_PKG_VERSION"), paths::data_dir().display()));
                let report = d.reconcile()?;
                log(&format!("reconcile: {report}"));
                match swarm::recover_proven_no_spawn(&mut d.store.lock().unwrap()) {
                    Ok(count) => log(&format!("swarm unspawned director recovery: {count}")),
                    Err(error) => log(&format!("swarm unspawned director recovery deferred: {error:#}")),
                }
                let dispatches = swarm::recover_pending_dispatches(&d)?;
                log(&format!("swarm dispatch recovery: {dispatches}"));
                if let Err(e) = continuity::start(d.clone()) {
                    log(&format!("continuity did not start: {e:#}"));
                }
                server::serve(d, startup).await
            });
            if let Err(e) = result {
                log(&format!("fatal: {e:#}"));
                eprintln!("overseerd: {e:#}");
                std::process::exit(1);
            }
        }
        Some("ctl") => {
            let method = args.get(2).unwrap_or_else(|| usage());
            let params = args.get(3).map(|s| serde_json::from_str::<serde_json::Value>(s).expect("params must be JSON")).unwrap_or(serde_json::json!({}));
            let mut conn = match std::os::unix::net::UnixStream::connect(paths::socket_path()) {
                Ok(c) => c,
                Err(e) => {
                    eprintln!("cannot connect to {}: {e}", paths::socket_path().display());
                    std::process::exit(1);
                }
            };
            let msg = serde_json::json!({"id": 1, "method": method, "params": params});
            conn.write_all(format!("{msg}\n").as_bytes()).unwrap();
            let reader = BufReader::new(conn);
            for line in reader.lines() {
                let line = line.unwrap();
                println!("{line}");
                if method != "events.subscribe" {
                    break;
                }
            }
        }
        _ => usage(),
    }
}
