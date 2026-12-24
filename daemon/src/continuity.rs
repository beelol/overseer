//! Continuity (Gate L): keep working when the connection drops.
//!
//! This module holds what the daemon knows and decides about the connection:
//! - the **settings** (`overseer.continuity.*`), owned and enforced here so they hold with VS Code
//!   closed (AC-88), and the one-time notice (AC-98);
//! - the **connection state**, online, degraded or offline, decided from the system's own answer,
//!   the probes and the agents' errors, so that an outage is never taken for being offline (AC-83);
//! - the protocol methods for all of it, and for the local inventory, pick and guard in `local.rs`.
//!
//! Design: docs/rfcs/offline-mode.md.

use crate::accounts::provider_of;
use crate::daemon::{now, Daemon, ACTIVE};
use crate::local::{self, PickOptions};
use crate::net::{self, Baseline, Probe, SystemAnswer, SystemNet};
use crate::sys::{self, Pressure, GIB};
use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

// ------------------------------------------------------------------ settings

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
// Unknown keys are ignored: a key a setting no longer has (such as `returnOnline`) is dropped on
// reading and the rest of the stored settings stay. `merged` still refuses an unknown key in a change.
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// Continuity: fail over and go local on its own. Off: wait and retry.
    pub enabled: bool,
    /// Preference among working providers for failover. Providers with accounts that are not
    /// listed follow in the order their accounts were added; local is always last.
    pub provider_order: Vec<String>,
    /// Accounts disabled for automatic selection and failover. New accounts are allowed.
    pub excluded_profiles: Vec<String>,
    /// Whether automatic recovery may use a local model.
    pub local_fallback_enabled: bool,
    /// Local base tags automatic recovery may choose. `None` means every eligible current model.
    pub allowed_local_models: Option<Vec<String>>,
    pub allow_model_downloads: bool,
    pub allow_ollama_install: bool,
    /// Off until asked: keep the best-fitting eligible model downloaded while online.
    pub prefetch: bool,
    pub ram_ceiling_percent: u64,
    /// `None` is max(4 GiB, 10% of total).
    #[serde(rename = "ramHeadroomGiB")]
    pub ram_headroom_gib: Option<f64>,
    pub context_target: u64,
    pub context_floor: u64,
    pub preferred_models: Vec<String>,
    pub allow_unverified_models: bool,
    pub local_harness: String,
    pub retry_cap_seconds: u64,
    pub retry_for_hours: u64,
    pub stall_seconds: u64,
    pub probes: bool,
    pub ollama_idle_minutes: u64,
    pub registry: String,
    /// Keep the local limit log (`limit_capture`): each real usage limit, what Overseer decided and
    /// how the next turn went, in a file on this Mac only.
    pub limit_log: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: true,
            provider_order: vec!["openai".into(), "anthropic".into()],
            excluded_profiles: Vec::new(),
            local_fallback_enabled: true,
            allowed_local_models: None,
            allow_model_downloads: false,
            allow_ollama_install: false,
            // On by default since the owner's decision; it acts only once downloads are allowed.
            prefetch: true,
            ram_ceiling_percent: 40,
            ram_headroom_gib: None,
            context_target: 65536,
            context_floor: 16384,
            preferred_models: Vec::new(),
            allow_unverified_models: false,
            local_harness: "opencode".into(),
            retry_cap_seconds: 120,
            retry_for_hours: 36,
            stall_seconds: 90,
            probes: true,
            ollama_idle_minutes: 30,
            registry: String::new(),
            limit_log: true,
        }
    }
}

pub const KNOWN_PROVIDERS: &[&str] = &["openai", "anthropic"];
/// Overseer's credential-free Codex profile for `codex exec --oss`. It is
/// separate from every ChatGPT account and from the user's own Codex config.
pub const LOCAL_CODEX_PROFILE: &str = "local-ollama-codex";

impl Settings {
    /// Every range the daemon enforces, with the reason a value is refused.
    pub fn validate(&self) -> Result<()> {
        let within = |name: &str, value: u64, low: u64, high: u64, unit: &str| -> Result<()> {
            if value < low || value > high {
                bail!("{name} must be between {low} and {high}{unit}; {value} was refused");
            }
            Ok(())
        };
        within("ramCeilingPercent", self.ram_ceiling_percent, 10, local::MAX_CEILING_PERCENT, " percent (one model never takes more than half of the memory)")?;
        if let Some(h) = self.ram_headroom_gib {
            if !(1.0..=1024.0).contains(&h) {
                bail!("ramHeadroomGiB must be between 1 and 1024; {h} was refused");
            }
        }
        within("contextFloor", self.context_floor, 8192, 262_144, " tokens")?;
        within("contextTarget", self.context_target, self.context_floor, 1_048_576, " tokens (it cannot be under the floor)")?;
        within("retryCapSeconds", self.retry_cap_seconds, 5, 3600, " seconds")?;
        within("retryForHours", self.retry_for_hours, 1, 36, " hours (the owner's limit is 36 hours)")?;
        within("stallSeconds", self.stall_seconds, 30, 3600, " seconds")?;
        within("ollamaIdleMinutes", self.ollama_idle_minutes, 1, 1440, " minutes")?;
        if !["opencode", "codex"].contains(&self.local_harness.as_str()) {
            bail!("localHarness must be opencode or codex; {:?} was refused", self.local_harness);
        }
        let mut seen = BTreeSet::new();
        for p in &self.provider_order {
            if p == "local" {
                bail!("providerOrder lists online providers; local is always last and is not listed");
            }
            if !p.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') || p.is_empty() {
                bail!("providerOrder has an entry that is not a provider id: {p:?}");
            }
            if !seen.insert(p) {
                bail!("providerOrder lists {p} twice");
            }
        }
        if !self.registry.is_empty() && !self.registry.starts_with("https://") {
            bail!("registry must be empty or an https address; {:?} was refused", self.registry);
        }
        if self.excluded_profiles.len() > 256 || self.excluded_profiles.iter().any(|id|
            id.is_empty() || id.len() > 120 || id.chars().any(|c| c.is_control() || c.is_whitespace())) {
            bail!("excludedProfiles must be a bounded list of account IDs");
        }
        for tag in &self.preferred_models {
            if tag.is_empty() || tag.len() > 120 || tag.contains(char::is_whitespace) {
                bail!("preferredModels has an entry that is not a model tag: {tag:?}");
            }
        }
        if self.allowed_local_models.as_ref().is_some_and(|models| models.len() > 256) {
            bail!("allowedLocalModels must contain at most 256 model tags");
        }
        for tag in self.allowed_local_models.iter().flatten() {
            if tag.is_empty() || tag.len() > 120 || tag.contains(char::is_whitespace) {
                bail!("allowedLocalModels has an entry that is not a model tag: {tag:?}");
            }
        }
        Ok(())
    }

    /// Lays `values` (the keys of `overseer.continuity.*`) over these settings and validates the
    /// result. An unknown key or an out-of-range value refuses the whole change.
    pub fn merged(&self, values: &Value) -> Result<Self> {
        let Some(obj) = values.as_object() else { bail!("settings must be an object of setting names and values") };
        let mut all = serde_json::to_value(self)?;
        for (k, v) in obj {
            if all.get(k).is_none() {
                bail!("{k} is not a Continuity setting");
            }
            all[k] = v.clone();
        }
        let next: Settings = serde_json::from_value(all).map_err(|e| anyhow!("a setting has the wrong type: {e}"))?;
        next.validate()?;
        Ok(next)
    }

    pub fn allows_profile(&self, id: &str) -> bool {
        !self.excluded_profiles.iter().any(|excluded| excluded == id)
    }

    pub fn pick_options(&self, may_download: bool) -> PickOptions {
        PickOptions {
            ceiling_percent: self.ram_ceiling_percent,
            headroom: self.ram_headroom_gib.map(|g| (g * GIB as f64) as u64),
            context_target: self.context_target,
            context_floor: self.context_floor,
            preferred: self.preferred_models.clone(),
            allowed: None,
            allow_unverified: self.allow_unverified_models,
            download_runtimes: None,
            harness: self.local_harness.clone(),
            may_download,
        }
    }

    /// Options for a choice Overseer makes on its own. `None` means local fallback is off.
    pub fn automatic_pick_options(&self, may_download: bool) -> Option<PickOptions> {
        if !self.local_fallback_enabled {
            return None;
        }
        let mut options = self.pick_options(may_download);
        options.allowed = self.allowed_local_models.as_ref().map(|models| models.iter().cloned().collect());
        Some(options)
    }
}

// ------------------------------------------------------------------ connection state

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Conn {
    Online,
    Degraded,
    Offline,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Health {
    /// `None`: unknown (probes are off and no agent has reported).
    pub reachable: Option<bool>,
    pub reason: String,
    /// `probe`, `agents` or `unknown`.
    pub source: String,
}

/// What the agents themselves reported in the last two minutes.
#[derive(Default, Clone, Debug)]
pub struct Evidence {
    /// Providers that runs are using: active runs, and runs that reported a network error.
    pub in_use: BTreeSet<String>,
    /// Network-class errors per provider.
    pub network: BTreeMap<String, u64>,
    /// Of those, errors that say the provider itself is failing (5xx, 529, overloaded).
    pub outage: BTreeMap<String, u64>,
    /// Newest network-class error, to start a probe round at once.
    pub newest_ms: i64,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Decision {
    pub state: Conn,
    pub reason: String,
    /// Providers that cannot be reached, in a stable order.
    pub unreachable: Vec<String>,
    /// Degraded with no provider left: the policy acts as if offline.
    pub acts_offline: bool,
    pub providers: BTreeMap<String, Health>,
}

pub fn provider_name(id: &str) -> String {
    match id {
        "openai" => "OpenAI".into(),
        "anthropic" => "Claude".into(),
        "local" => "Local".into(),
        "google" => "Gemini".into(),
        "antigravity" => "Antigravity".into(),
        other => other.to_string(),
    }
}

fn names(ids: &[String]) -> String {
    let mut n: Vec<String> = ids.iter().map(|i| provider_name(i)).collect();
    n.sort();
    match n.len() {
        0 => String::new(),
        1 => n.remove(0),
        _ => {
            let last = n.pop().unwrap();
            format!("{} and {last}", n.join(", "))
        }
    }
}

/// The decision rule of the RFC. Pure: the same inputs always give the same state.
pub fn decide(system: &SystemAnswer, baseline: Option<&Baseline>, probes: &BTreeMap<String, Probe>, probes_on: bool, agents: &Evidence) -> Decision {
    let mut providers: BTreeMap<String, Health> = BTreeMap::new();
    let unknown = || Health { reachable: None, reason: "not checked".into(), source: "unknown".into() };
    for id in KNOWN_PROVIDERS {
        providers.insert(id.to_string(), unknown());
    }
    if system.state == SystemNet::NoNetwork {
        return Decision { state: Conn::Offline, reason: "no network (system)".into(), unreachable: Vec::new(), acts_offline: true, providers };
    }
    if let Some(b) = baseline.filter(|b| !b.ok()) {
        return Decision { state: Conn::Offline, reason: format!("no working connection ({})", b.failure()), unreachable: Vec::new(), acts_offline: true, providers };
    }
    for id in KNOWN_PROVIDERS {
        let id = id.to_string();
        let outage = agents.outage.get(&id).copied().unwrap_or(0);
        let network = agents.network.get(&id).copied().unwrap_or(0);
        let health = match probes.get(&id).filter(|_| probes_on) {
            Some(p) if !p.ok => Health { reachable: Some(false), reason: p.reason.clone(), source: "probe".into() },
            // The hosts answer, but the agents keep getting 5xx or 529 from them: an outage.
            Some(_) if outage >= 2 => Health { reachable: Some(false), reason: "outage".into(), source: "agents".into() },
            Some(p) => Health { reachable: Some(true), reason: p.reason.clone(), source: "probe".into() },
            None if network >= 1 => Health { reachable: Some(false), reason: if outage >= 1 { "outage".into() } else { "connect".into() }, source: "agents".into() },
            None => unknown(),
        };
        providers.insert(id, health);
    }
    let unreachable: Vec<String> = providers.iter().filter(|(_, h)| h.reachable == Some(false)).map(|(k, _)| k.clone()).collect();
    if unreachable.is_empty() {
        return Decision { state: Conn::Online, reason: "connected".into(), unreachable, acts_offline: false, providers };
    }
    if !probes_on {
        // Without probes nothing confirms that the internet works, so every provider in use failing
        // on connection errors is read as the connection being gone.
        let connect_level = |id: &String| providers.get(id).is_some_and(|h| h.reachable == Some(false) && h.reason == "connect");
        if !agents.in_use.is_empty() && agents.in_use.iter().all(connect_level) {
            return Decision { state: Conn::Offline, reason: "all agents lost their connection".into(), unreachable, acts_offline: true, providers };
        }
    }
    let none_left = KNOWN_PROVIDERS.iter().all(|id| unreachable.iter().any(|u| u == id));
    Decision { state: Conn::Degraded, reason: format!("{} unreachable", names(&unreachable)), acts_offline: none_left, unreachable, providers }
}

#[derive(Serialize, Clone, Debug)]
pub struct Status {
    pub state: Conn,
    pub reason: String,
    pub unreachable: Vec<String>,
    pub acts_offline: bool,
    pub providers: BTreeMap<String, Health>,
    /// What the system itself said.
    pub system: SystemAnswer,
    pub baseline: Option<Baseline>,
    pub probes: bool,
    /// When this state began, and when it was last checked.
    pub since_ms: i64,
    /// When the state or what cannot be reached last changed.
    pub changed_ms: i64,
    pub checked_ms: i64,
    pub probed_ms: Option<i64>,
}

struct Shared {
    settings: Settings,
    status: Status,
    /// A decision seen once and waiting for its second reading.
    pending: Option<Decision>,
    baseline: Option<Baseline>,
    probes: BTreeMap<String, Probe>,
    last_probe: Option<Instant>,
    last_system: SystemNet,
    newest_error_ms: i64,
    force: bool,
    /// When the round whose answers are kept began: a round that began earlier is stale.
    probe_started: Option<Instant>,
}

static SHARED: OnceLock<Mutex<Shared>> = OnceLock::new();
// Serialize whole settings mutations, including persistence and the confirmed event.
static SETTINGS_WRITE: Mutex<()> = Mutex::new(());

fn shared() -> Result<std::sync::MutexGuard<'static, Shared>> {
    SHARED.get().ok_or_else(|| anyhow!("Continuity has not started"))?.lock().map_err(|_| anyhow!("Continuity state is poisoned"))
}

fn millis(var: &str, default: u64) -> Duration {
    Duration::from_millis(crate::test_hooks::var(var).ok().and_then(|v| v.parse().ok()).unwrap_or(default))
}

// ------------------------------------------------------------------ store

pub fn meta_get(d: &Daemon, key: &str) -> Option<String> {
    use rusqlite::OptionalExtension;
    d.store.lock().unwrap().conn.query_row("SELECT value FROM meta WHERE key=?1", [key], |r| r.get::<_, String>(0)).optional().ok().flatten()
}

pub fn meta_set(d: &Daemon, key: &str, value: &str) -> Result<()> {
    d.store.lock().unwrap().conn.execute("INSERT INTO meta(key, value) VALUES(?1, ?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [key, value])?;
    Ok(())
}

pub(crate) fn load_settings_with_conn(conn: &rusqlite::Connection) -> Settings {
    use rusqlite::OptionalExtension;
    // A stored value that does not read or validate falls back to the defaults; keys a setting no
    // longer has are ignored. Nothing stored is rewritten.
    conn.query_row("SELECT value FROM meta WHERE key='continuity.settings'", [], |row| row.get::<_, String>(0))
        .optional().ok().flatten().and_then(|t| serde_json::from_str::<Settings>(&t).ok())
        .filter(|s| s.validate().is_ok()).unwrap_or_default()
}

fn load_settings(d: &Daemon) -> Settings {
    load_settings_with_conn(&d.store.lock().unwrap().conn)
}

pub fn settings() -> Settings {
    shared().map(|s| s.settings.clone()).unwrap_or_default()
}

/// Readers keep the existing shared-state/store lock order. Never retain the
/// shared-state guard while persisting; both settings APIs use this writer gate.
fn mutate_settings(d: &Arc<Daemon>, change: impl FnOnce(Settings) -> Result<Settings>) -> Result<Settings> {
    let _write = SETTINGS_WRITE.lock().map_err(|_| anyhow!("Continuity settings writer is unavailable"))?;
    let current = { shared()?.settings.clone() };
    let next = change(current.clone())?;
    next.validate()?;
    if current != next {
        meta_set(d, "continuity.settings", &serde_json::to_string(&next)?)?;
        {
            let mut state = shared()?;
            state.settings = next.clone();
            state.force = true;
        }
        d.emit(None, None, "continuity_settings", "user", "exact", json!({"settings": next}))?;
    }
    Ok(next)
}

/// A removed account leaves the list of accounts kept out of automatic use.
pub fn forget_account(d: &Arc<Daemon>, id: &str) -> Result<()> {
    mutate_settings(d, |mut current| {
        current.excluded_profiles.retain(|excluded| excluded != id);
        Ok(current)
    })?;
    Ok(())
}

pub fn status() -> Option<Status> {
    shared().ok().map(|s| s.status.clone())
}

/// What the agents reported in the last two minutes, and which providers are in use.
pub fn evidence(d: &Daemon) -> Evidence {
    let mut e = Evidence::default();
    let store = d.store.lock().unwrap();
    if let Ok(runs) = store.runs() {
        for r in runs.iter().filter(|r| r.parent_run_id.is_none() && ACTIVE.contains(&r.status.as_str())) {
            let p = provider_of(&r.harness);
            if KNOWN_PROVIDERS.contains(&p) {
                e.in_use.insert(p.to_string());
            }
        }
    }
    let since = now() - 120_000;
    if let Ok(mut stmt) = store.conn.prepare("SELECT r.harness, e.payload, e.ts FROM events e JOIN runs r ON r.id = e.run_id WHERE e.kind='error' AND e.ts > ?1 AND (e.payload LIKE '%\"network\"%' OR e.payload LIKE '%\"service_unavailable\"%')") {
        let rows = stmt.query_map([since], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)));
        for (harness, payload, ts) in rows.into_iter().flatten().flatten() {
            let v: Value = serde_json::from_str(&payload).unwrap_or(Value::Null);
            if v["class"] != "network" && v["class"] != "service_unavailable" {
                continue;
            }
            let p = provider_of(&harness).to_string();
            // A provider whose run just failed was in use, even though the run has ended.
            if KNOWN_PROVIDERS.contains(&p.as_str()) {
                e.in_use.insert(p.clone());
            }
            *e.network.entry(p.clone()).or_default() += 1;
            // A typed 5xx (or overloaded) answer: the provider answered with a failure of its own.
            if v["class"] == "service_unavailable" {
                *e.outage.entry(p).or_default() += 1;
            }
            e.newest_ms = e.newest_ms.max(ts);
        }
    }
    e
}

// ------------------------------------------------------------------ the monitor

/// Probes can be switched off from outside (`OVERSEER_CONTINUITY_PROBES=off`), whatever the
/// setting says: the automated tests of the rest of the daemon never reach the network.
fn probes_allowed(settings: &Settings) -> bool {
    settings.probes && std::env::var("OVERSEER_CONTINUITY_PROBES").map(|v| v != "off").unwrap_or(true)
}

/// Starts Continuity: loads the settings, asks the system (which is quick and local), and watches
/// the connection for as long as the daemon runs. The probes, which take the network's time, run
/// from the watching thread, so the daemon never waits for them to start.
pub fn start(d: Arc<Daemon>) -> Result<()> {
    {
        let store = d.store.lock().unwrap();
        local::ensure_tables(&store.conn)?;
        crate::handoff::ensure_tables(&store.conn)?;
    }
    let settings = load_settings(&d);
    let system = net::system();
    let probes_on = probes_allowed(&settings);
    let first = decide(&system, None, &BTreeMap::new(), false, &evidence(&d));
    let at = now();
    let status = Status { state: first.state, reason: first.reason.clone(), unreachable: first.unreachable.clone(), acts_offline: first.acts_offline, providers: first.providers.clone(), system: system.clone(), baseline: None, probes: probes_on, since_ms: at, changed_ms: at, checked_ms: at, probed_ms: None };
    let shared = Shared { settings, status: status.clone(), pending: None, baseline: None, probes: BTreeMap::new(), last_probe: None, last_system: system.state, newest_error_ms: 0, force: true, probe_started: None };
    if SHARED.set(Mutex::new(shared)).is_err() {
        bail!("Continuity was started twice");
    }
    crate::log(&format!("continuity: {:?} ({}); system: {}", status.state, status.reason, status.system.detail));
    d.emit(None, None, "connection", "daemon", "exact", json!({"status": status, "previous": Value::Null, "first": true}))?;
    // Starting a run again needs the daemon's runtime; the thread carries its handle.
    let runtime = tokio::runtime::Handle::try_current().ok();
    std::thread::Builder::new().name("continuity".into()).spawn(move || {
        let _runtime = runtime.as_ref().map(|h| h.enter());
        let mut first = true;
        loop {
            if !std::mem::take(&mut first) {
                std::thread::sleep(millis("OVERSEER_TEST_CONTINUITY_TICK_MS", 5000));
            }
            // One bad pass never ends the watch.
            match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| tick(&d))) {
                Ok(Ok(_)) => {}
                Ok(Err(e)) => crate::log(&format!("continuity: check failed: {e:#}")),
                Err(_) => crate::log("continuity: a check panicked; the watch goes on"),
            }
        }
    })?;
    Ok(())
}

/// One check of the connection, then one pass over everything that waits on it.
pub fn tick(d: &Arc<Daemon>) -> Result<Status> {
    let status = check(d)?;
    if let Err(e) = crate::handoff::tick(d) {
        crate::log(&format!("continuity: the waiting runs could not be looked after: {e:#}"));
    }
    if let Err(e) = idle::maintain(d) {
        crate::log(&format!("continuity: local model idle check failed: {e:#}"));
    }
    crate::mlx_runtime::maintain(d);
    Ok(status)
}

/// The system is asked every time; the probes run when they are due: every 30 seconds
/// while runs are active or waiting, every 5 minutes otherwise, and at once when the system's
/// answer changes, an agent reports a network error, or a check is asked for.
fn check(d: &Arc<Daemon>) -> Result<Status> {
    let system = net::system();
    let agents = evidence(d);
    let (probes_on, due) = {
        let s = shared()?;
        let busy = !agents.in_use.is_empty() || s.status.state != Conn::Online;
        let every = if busy { millis("OVERSEER_TEST_PROBE_MS", 30_000) } else { millis("OVERSEER_TEST_PROBE_IDLE_MS", 300_000) };
        let due = s.force || system.state != s.last_system || agents.newest_ms > s.newest_error_ms || s.last_probe.is_none_or(|t| t.elapsed() >= every);
        (probes_allowed(&s.settings), due)
    };
    let started = Instant::now();
    let fresh = (probes_on && due && system.state != SystemNet::NoNetwork).then(net::probe_round);
    let mut s = shared()?;
    if let Some((baseline, probes)) = fresh {
        // Rounds can overlap (Check now beside the periodic check), and one that waits on a
        // host's timeout can end after a later one: its answer is older, so it is dropped rather
        // than undoing the newer one (found with the simulated network: a stale timeout put the
        // state back to "unreachable" for up to five minutes).
        if s.probe_started.is_none_or(|t| t <= started) {
            s.baseline = baseline;
            s.probes = probes;
            s.last_probe = Some(Instant::now());
            s.probe_started = Some(started);
            s.status.probed_ms = Some(now());
        }
    }
    if !probes_on || system.state == SystemNet::NoNetwork {
        s.baseline = None;
        s.probes.clear();
        if system.state == SystemNet::NoNetwork {
            s.last_probe = None; // probe as soon as the system says connected again
            s.probe_started = Some(Instant::now()); // and drop any round that began before
        }
    }
    s.force = false;
    s.last_system = system.state;
    s.newest_error_ms = s.newest_error_ms.max(agents.newest_ms);
    let decision = decide(&system, s.baseline.as_ref(), &s.probes, probes_on, &agents);
    s.status.system = system.clone();
    s.status.baseline = s.baseline.clone();
    s.status.probes = probes_on;
    s.status.checked_ms = now();
    let same = s.status.state == decision.state && s.status.reason == decision.reason && s.status.unreachable == decision.unreachable;
    if same {
        s.pending = None;
        s.status.providers = decision.providers;
        let status = s.status.clone();
        drop(s);
        // While online, the pick that still needs a download is fetched, if the owner asked for that.
        if let Some(tag) = crate::downloads::prefetch(d) {
            crate::log(&format!("continuity: prefetching {tag}"));
        }
        return Ok(status);
    }
    // A change needs two readings that agree, except the system's own "no network", which is
    // trusted at once.
    let immediate = system.state == SystemNet::NoNetwork;
    if !immediate && s.pending.as_ref() != Some(&decision) {
        s.pending = Some(decision);
        return Ok(s.status.clone());
    }
    let previous = json!({"state": s.status.state, "reason": s.status.reason, "since_ms": s.status.since_ms});
    s.pending = None;
    if s.status.state != decision.state {
        s.status.since_ms = now();
    }
    s.status.changed_ms = now();
    s.status.state = decision.state;
    s.status.reason = decision.reason;
    s.status.unreachable = decision.unreachable;
    s.status.acts_offline = decision.acts_offline;
    s.status.providers = decision.providers;
    let status = s.status.clone();
    drop(s);
    crate::log(&format!("continuity: {:?} ({}); system: {}", status.state, status.reason, status.system.detail));
    d.emit(None, None, "connection", "daemon", "exact", json!({"status": status, "previous": previous}))?;
    Ok(status)
}

// ------------------------------------------------------------------ local models

fn download_runtimes(settings: &Settings, ollama: &local::Ollama) -> BTreeSet<String> {
    let mut runtimes = BTreeSet::new();
    if !settings.allow_model_downloads || !status().is_some_and(|s| s.state != Conn::Offline) {
        return runtimes;
    }
    if ollama.running || settings.allow_ollama_install {
        runtimes.insert("ollama".into());
    }
    if settings.local_harness == "opencode"
        && crate::mlx_runtime::supported()
        && (crate::mlx_runtime::available() || settings.allow_ollama_install)
    {
        runtimes.insert("mlx".into());
    }
    runtimes
}

fn automatic_download_runtimes(settings: &Settings, catalogue: &[local::Entry], available: BTreeSet<String>) -> BTreeSet<String> {
    let allowed = settings.allowed_local_models.as_ref();
    let mut used = BTreeSet::new();
    for entry in catalogue.iter().filter(|entry| allowed.is_none_or(|models| models.contains(&entry.tag))) {
        if available.contains("ollama") {
            used.insert("ollama".into());
        }
        for variant in &entry.variants {
            if available.contains(&variant.runtime) {
                used.insert(variant.runtime.clone());
            }
        }
    }
    used
}

struct Local {
    inventory: local::Inventory,
    runtime_models: Vec<local::RuntimeModel>,
    catalogue: Vec<local::Entry>,
    measured: local::Measured,
}

impl Local {
    fn base(&self, tag: &str) -> String {
        self.inventory
            .models
            .iter()
            .find(|m| m.tag == tag)
            .map(|m| m.base.clone())
            .unwrap_or_else(|| tag.to_string())
    }

    // A usable copy is always shared. A raised floor may require replacing the
    // one known short copy, even if the new window would fit beside it. Never
    // reclaim other tags to work around a protected or ambiguous copy.
    fn replacements<'a>(
        &self,
        base: &str,
        floor: u64,
        loaded: &'a [local::Loaded],
        idle: &BTreeSet<String>,
    ) -> Result<Vec<&'a local::Loaded>> {
        let same: Vec<_> = loaded.iter().filter(|x| self.base(&x.tag) == base).collect();
        if same.is_empty() {
            return Ok(loaded.iter().filter(|x| idle.contains(&x.tag)).collect());
        }
        if same.iter().any(|x| x.context.unwrap_or(0) >= floor) {
            return Ok(Vec::new());
        }
        match same.as_slice() {
            [copy] if copy.context.unwrap_or(0) > 0 && idle.contains(&copy.tag) => Ok(same),
            _ => bail!("{base} is already in use without a sufficient context window. Choose another model or wait for it to finish."),
        }
    }

    // Preview only. A real load still has to pass the guard after reclamation.
    fn fit(
        &self,
        tag: &str,
        context: u64,
        opts: &local::PickOptions,
        idle: &BTreeSet<String>,
    ) -> Result<Value> {
        let inventory = &self.inventory;
        let replacements = self.replacements(&self.base(tag), opts.context_floor, &inventory.loaded, idle)?;
        let mut memory = sys::memory()?;
        let current = local::approve_with(
            &memory,
            tag,
            context,
            &inventory.models,
            &inventory.loaded,
            &self.catalogue,
            &self.measured,
            opts,
        );
        if current.is_ok() || replacements.is_empty() {
            return current;
        }
        let mut kept = Vec::new();
        for copy in &inventory.loaded {
            if replacements.iter().any(|x| x.tag == copy.tag) {
                memory.available = memory.available.saturating_add(copy.size).min(memory.total);
            } else {
                kept.push(copy.clone());
            }
        }
        local::approve_with(
            &memory,
            tag,
            context,
            &inventory.models,
            &kept,
            &self.catalogue,
            &self.measured,
            opts,
        )
        .or(current)
    }
}

/// The inventory, the catalogue and the measured sizes; what Ollama reports for loaded models is
/// recorded on the way.
fn gather(d: &Daemon) -> Local {
    let inventory = local::inventory();
    let catalogue = local::catalogue();
    let settings = settings();
    let harness = settings.local_harness;
    let mut runtime_models = crate::mlx_runtime::installed_models().unwrap_or_default();
    for model in &mut runtime_models {
        let verified = catalogue.iter().flat_map(|entry| &entry.variants).any(|variant| {
            variant.runtime == model.runtime && variant.model == model.model && variant.verified[&harness]["status"] == "passed"
        });
        if verified || settings.allow_unverified_models {
            model.capabilities.push("tools".into());
        }
    }
    let store = d.store.lock().unwrap();
    if let Ok(new) = local::record_measured(&store.conn, &inventory.models, &inventory.loaded, inventory.ollama.version.as_deref(), now()) {
        for (tag, ctx, bytes) in new {
            crate::log(&format!("continuity: measured {tag} at a {ctx}-token context: {} GiB", sys::gib(bytes)));
        }
    }
    let measured = local::measured(&store.conn);
    Local { inventory, runtime_models, catalogue, measured }
}

pub fn pick_value(d: &Daemon) -> Result<Value> {
    let settings = settings();
    let l = gather(d);
    let memory = l.inventory.memory.clone().ok_or_else(|| anyhow!("memory cannot be read ({}), so no model is picked", l.inventory.memory_error.clone().unwrap_or_default()))?;
    let runtimes = automatic_download_runtimes(&settings, &l.catalogue, download_runtimes(&settings, &l.inventory.ollama));
    let mut opts = settings.automatic_pick_options(!runtimes.is_empty())
        .ok_or_else(|| anyhow!("local fallback is off"))?;
    opts.download_runtimes = Some(runtimes);
    let pick = local::pick_with_runtimes(&memory, &l.inventory.models, &l.inventory.loaded, &l.runtime_models, &l.catalogue, &l.measured, &opts, &crate::mlx_runtime::platform());
    Ok(json!({"pick": pick, "ollama": l.inventory.ollama, "harness": settings.local_harness, "may_download": opts.may_download, "context_target": opts.context_target, "context_floor": opts.context_floor}))
}

/// Every local model a person could choose, with its fit on this machine now (AC-94): the base
/// models that are installed and call tools, and the catalogue's models that are not installed.
/// A fit is the guard's own answer (`local::approve`), so a badge never promises what a run would
/// be refused: the longest of the usual contexts that fits, or why none does.
pub fn local_models(d: &Daemon) -> Result<Value> {
    let settings = settings();
    let l = gather(d);
    let runtimes = download_runtimes(&settings, &l.inventory.ollama);
    let mut opts = settings.pick_options(!runtimes.is_empty());
    opts.download_runtimes = Some(runtimes.clone());
    let memory = l.inventory.memory.clone();
    let budget = memory.as_ref().map(|m| local::budget(m, &opts, 0));
    let reclaimable = idle::reclaimable(d, &l.inventory.loaded, "")?;
    let mut out = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let verdict = |base: &str| -> (String, Option<String>) {
        match l.catalogue.iter().find(|e| e.tag == base) {
            Some(e) if e.verified_with(&settings.local_harness) => ("passed".into(), None),
            Some(e) if e.verified[&settings.local_harness]["status"] == "failed" => ("failed".into(), Some(e.verification_note(&settings.local_harness))),
            Some(e) => ("unverified".into(), Some(e.verification_note(&settings.local_harness))),
            None => ("unverified".into(), Some(format!("not in the catalogue, so not verified with {}", settings.local_harness))),
        }
    };
    // Installed: one entry per base model; the tags that set a context are ways to run it.
    for m in l.inventory.models.iter().filter(|m| m.base == m.tag || !l.inventory.models.iter().any(|b| b.tag == m.base)) {
        if !seen.insert(m.tag.clone()) {
            continue;
        }
        let tools = m.capabilities.iter().any(|c| c == "tools");
        let (verified, note) = verdict(&m.tag);
        // The fit shown before launch must honor the window of an explicitly named tag.
        let steps = m.configured_context.map(|window| vec![window]).unwrap_or_else(||
            local::context_steps(opts.context_target, opts.context_floor, m.max_context.unwrap_or(local::COMFORTABLE_CONTEXT)));
        let mut fit = json!({"status": "too_big"});
        let mut refused = None;
        for context in &steps {
            match l.fit(&m.tag, *context, &opts, &reclaimable) {
                Ok(a) => {
                    fit = json!({"status": "fits", "context": context, "bytes": a["bytes"], "measured": a["measured"], "already_loaded": a["already_loaded"],
                        "context_bytes": local::estimate(0, m.geometry.as_ref(), *context)});
                    break;
                }
                Err(e) => refused = Some(e.to_string()),
            }
        }
        if steps.is_empty() {
            fit = json!({"status": "too_small", "detail": format!("its longest context ({}) is under the floor ({})", m.max_context.unwrap_or(0), opts.context_floor)});
        } else if fit["status"] == "too_big" {
            fit["detail"] = json!(refused);
            fit["bytes"] = json!(l.measured.get(&(m.tag.clone(), opts.context_floor)).copied().or_else(|| local::estimate(m.size, m.geometry.as_ref(), opts.context_floor)));
        }
        if !tools {
            fit = json!({"status": "no_tools", "detail": "Ollama does not report tool calling for it"});
        }
        let loaded = l.inventory.loaded.iter().filter(|x| x.tag == m.tag || l.inventory.models.iter().any(|t| t.tag == x.tag && t.base == m.tag)).map(|x| json!({"tag": x.tag, "bytes": x.size, "context": x.context})).collect::<Vec<_>>();
        // A running agent stores the resolved tag. Keep its menu on the
        // installed model even after that context is released from memory.
        let context_tags: Vec<_> = l.inventory.models.iter()
            .filter(|t| t.base == m.tag && t.tag != m.tag && t.configured_context.is_some())
            .map(|t| &t.tag).collect();
        out.push(json!({"tag": m.tag, "context_tags": context_tags, "installed": true, "disk_bytes": m.size, "parameters": m.parameter_size, "tools": tools, "verified": verified, "note": note, "fit": fit, "loaded": loaded,
            "eligible": tools && (verified == "passed" || settings.allow_unverified_models)}));
    }
    // Not installed: what the catalogue knows, with the size of the download.
    for e in l.catalogue.iter().filter(|e| !seen.contains(&e.tag)) {
        let (verified, note) = verdict(&e.tag);
        out.push(json!({"tag": e.tag, "installed": false, "disk_bytes": e.disk_bytes, "tools": true, "verified": verified, "note": note, "loaded": [],
            "fit": {"status": "not_installed", "download_bytes": e.disk_bytes, "may_download": opts.may_download}, "eligible": false}));
    }
    let automatic_runtimes = automatic_download_runtimes(&settings, &l.catalogue, runtimes);
    let automatic = settings.automatic_pick_options(!automatic_runtimes.is_empty()).map(|mut options| { options.download_runtimes = Some(automatic_runtimes); options });
    let pick = memory.as_ref().and_then(|m| automatic.as_ref().map(|automatic| local::pick_with_runtimes(m, &l.inventory.models, &l.inventory.loaded, &l.runtime_models, &l.catalogue, &l.measured, automatic, &crate::mlx_runtime::platform())));
    let runtime_variants: Vec<Value> = l.catalogue.iter().flat_map(|entry| entry.variants.iter().map(|variant| {
        let installed = l.runtime_models.iter().find(|model| model.runtime == variant.runtime && model.model == variant.model);
        json!({"tag": entry.tag, "runtime": variant.runtime, "model": variant.model, "source": variant.source, "revision": variant.revision,
            "disk_bytes": installed.map(|model| model.size).unwrap_or(variant.disk_bytes), "installed": installed.is_some(),
            "verified": variant.verified[&settings.local_harness]["status"], "note": variant.verified[&settings.local_harness]["note"]})
    })).collect();
    Ok(json!({"models": out, "runtime_variants": runtime_variants, "budget": budget, "ollama": l.inventory.ollama, "mlx": crate::mlx_runtime::status(d), "memory": memory, "harness": settings.local_harness,
        "pick": pick.as_ref().and_then(|p| p.chosen.as_ref()).map(|c| json!({"tag": c.tag, "run_tag": c.run_tag, "runtime": c.runtime, "model": c.model, "rationale": c.rationale, "context": c.context, "bytes": c.bytes, "installed": c.installed})),
        "why_no_pick": pick.as_ref().filter(|p| p.chosen.is_none()).and_then(|p| p.rejected.first()).map(|r| format!("{}: {}", r.tag, r.reason))}))
}

/// Everything the user interface shows about Continuity, in one answer.
pub fn ui(d: &Daemon) -> Result<Value> {
    let s = settings();
    let st = status();
    let notice = meta_get(d, "continuity.notice_shown").and_then(|v| v.parse::<i64>().ok());
    let waiting: Vec<Value> = crate::handoff::waiting(d);
    Ok(json!({
        "connection": st,
        "settings": s,
        "notice": {"show": s.enabled && notice.is_none(), "shown_ms": notice},
        "new_agents": st.as_ref().map(|st| crate::handoff::new_agents(d, st)),
        "local": local_models(d).ok(),
        "waiting": waiting,
        "handoffs": crate::handoff::handoffs(d),
        "downloads": crate::downloads::listing(d),
        "ollama": crate::ollama_install::status(d),
        "mlx": crate::mlx_runtime::status(d),
    }))
}

/// The guard every load passes (AC-140): fresh memory, Ollama's own list of loaded models, no
/// override. Errors say exactly why a model may not be loaded.
pub fn approve(d: &Daemon, tag: &str, context: u64) -> Result<Value> {
    let settings = settings();
    let l = gather(d);
    if !l.inventory.ollama.running {
        bail!("{}; nothing can be loaded", l.inventory.ollama.detail);
    }
    local::approve(tag, context, &l.inventory.models, &l.inventory.loaded, &l.catalogue, &l.measured, &settings.pick_options(false))
}

/// Loads a model under the guard: approved on fresh numbers, its context set through a tag that
/// shares the weights, and watched while it loads. What Ollama then measures is recorded.
fn load(d: &Daemon, tag: &str, context: u64) -> Result<Value> {
    let _gate = idle::GATE.lock().unwrap();
    let settings = settings();
    let approved = approve(d, tag, context)?;
    let base = approved["base"].as_str().unwrap_or(tag).to_string();
    let inventory = local::inventory();
    let run_tag = local::ensure_tag(&inventory.models, tag, &base, context)?;
    let memory = sys::memory()?;
    let headroom = local::headroom(memory.total, settings.pick_options(false).headroom);
    let before = json!({"available": memory.available, "pressure": memory.pressure});
    let loaded = local::load_guarded(&run_tag, context, headroom, &format!("{}m", settings.ollama_idle_minutes));
    let after = sys::memory().ok().map(|m| json!({"available": m.available, "pressure": m.pressure}));
    let measured = gather(d).inventory.loaded.into_iter().find(|l| l.tag == run_tag);
    let outcome = json!({"tag": tag, "run_tag": run_tag, "context": context, "approved": approved, "memory_before": before, "memory_after": after, "measured": measured, "error": loaded.as_ref().err().map(|e| e.to_string())});
    d.emit(None, None, "local_load", "daemon", "exact", outcome.clone())?;
    if loaded.is_ok() {
        let store = d.store.lock().unwrap();
        local::note_loaded(&store.conn, &run_tag, now());
        idle::cancel(&store.conn, &run_tag)?;
    }
    loaded.map(|l| json!({"loaded": l, "detail": outcome}))
}

mod idle;
pub use idle::release_unused_model;

fn ollama_tag(run: &crate::store::Run) -> Option<String> {
    let model = run.model.as_deref().filter(|_| is_local(run))?;
    let (provider, tag) = crate::opencode_bridge::provider_and_model(model);
    (provider == "ollama").then(|| local::canonical(tag))
}

fn local_tags_in_use(runs: &[crate::store::Run], except: &str, statuses: &[&str]) -> Vec<String> {
    runs.iter().filter(|r| r.id != except && statuses.contains(&r.status.as_str()))
        .filter_map(ollama_tag).collect()
}

/// Is this a run on a local model?
pub fn is_local(run: &crate::store::Run) -> bool {
    run.harness == crate::opencode_bridge::HARNESS
        || (run.harness == "opencode"
            && run.profile_id.as_deref() == Some(crate::opencode_bridge::LOCAL_PROFILE))
        || (matches!(run.harness.as_str(), "codex" | "codex-app")
            && run.profile_id.as_deref() == Some(LOCAL_CODEX_PROFILE))
}

/// A private Codex home used only for the credential-free Ollama transport.
pub fn local_codex_profile(d: &Daemon) -> Result<crate::store::Profile> {
    if let Some(profile) = d.store.lock().unwrap().profile(LOCAL_CODEX_PROFILE)? {
        return Ok(profile);
    }
    let home = crate::paths::profiles_dir().join(LOCAL_CODEX_PROFILE);
    crate::paths::ensure_private_dir(&home)?;
    let profile = crate::store::Profile {
        id: LOCAL_CODEX_PROFILE.into(),
        name: "Local models · Codex OSS".into(),
        harness: "codex".into(),
        home: Some(home.display().to_string()),
        is_system: false,
        created_ms: now(),
        account: None,
    };
    let _ = Daemon::profile_env(&profile);
    d.store.lock().unwrap().insert_profile(&profile)?;
    Ok(profile)
}

/// Before a local turn is launched: the model is chosen if none was, given a context, passed
/// through the guard, loaded under the watchdog, and named in Overseer's own OpenCode profile.
/// A refusal is an error with its reason, and nothing is launched.
///
/// Memory is looked at again for every turn. A copy that is loaded and no longer fits is
/// replaced by a smaller context or a smaller model, but only a copy Overseer loaded itself and
/// no other agent is working on; any other copy is shared as it is, which loads nothing.
pub fn prepare_local_run(d: &Arc<Daemon>, run: &mut crate::store::Run, profile_env: &mut BTreeMap<String, String>) -> Result<()> {
    let opencode_config_home = if run.harness == "codex-app" {
        profile_env.get("CODEX_HOME").ok_or_else(|| anyhow!(
            "local Codex runs use Overseer's own profile, never your ChatGPT login; this run has no private Codex folder"
        ))?;
        None
    } else {
        // This computer's own OpenCode sign-in is never a local run's profile, even where a dev or
        // test daemon gives it a folder of its own (paths::system_opencode_env).
        let own = match run.profile_id.as_deref() {
            Some(id) => d.store.lock().unwrap().profile(id)?.is_some_and(|p| p.is_system),
            None => false,
        };
        if own {
            bail!("local runs use Overseer's own OpenCode profile, never your own OpenCode configuration");
        }
        crate::opencode_bridge::env_for(profile_env)?;
        // Only configuration is per run. OpenCode still resumes from the same
        // session database when a different agent starts or the window changes.
        let config = crate::paths::runs_dir().join(&run.id).join("opencode-config");
        profile_env.insert("XDG_CONFIG_HOME".into(), config.display().to_string());
        Some(config)
    };
    let _gate = idle::GATE.lock().unwrap();
    let settings = settings();
    let mut l = gather(d);
    let runtimes = automatic_download_runtimes(&settings, &l.catalogue, download_runtimes(&settings, &l.inventory.ollama));
    let downloads_allowed = !runtimes.is_empty();
    let mut opts = settings.pick_options(downloads_allowed);
    opts.download_runtimes = Some(runtimes.clone());
    let memory = l.inventory.memory.clone().ok_or_else(|| anyhow!("memory cannot be read ({}), so no model is loaded", l.inventory.memory_error.clone().unwrap_or_default()))?;
    if memory.pressure == Pressure::Critical {
        bail!("the system reports critical memory pressure; nothing may be loaded and no local turn is started");
    }
    // Was this run's model chosen by Overseer? Then Overseer may choose again when memory is tighter.
    let chosen_before: Option<(String, u64, bool)> = d.store.lock().unwrap().events_after(0, Some(&run.id), 5000)?.into_iter().rev().find(|e| e.kind == "local_model").map(|e| (e.payload["model"].as_str().unwrap_or_default().to_string(), e.payload["context"].as_u64().unwrap_or(0), e.payload["auto"] == true));
    let named = run.model.clone().filter(|m| !m.is_empty());
    let auto = named.is_none() || chosen_before.as_ref().is_some_and(|(m, _, a)| *a && Some(m) == named.as_ref());
    let automatic = auto.then(|| settings.automatic_pick_options(downloads_allowed).map(|mut options| { options.download_runtimes = Some(runtimes); options })).flatten();
    if auto && automatic.is_none() {
        bail!("local fallback is off; no local model is selected automatically");
    }
    let mlx_choice = if let Some(model) = named.as_deref().and_then(|model| model.strip_prefix("mlx/")) {
        let pick = local::pick_with_runtimes(&memory, &l.inventory.models, &l.inventory.loaded, &l.runtime_models, &l.catalogue, &l.measured, &opts, &crate::mlx_runtime::platform());
        pick.chosen.iter().chain(&pick.alternatives).find(|choice| choice.runtime == "mlx" && choice.model == model).cloned()
            .ok_or_else(|| anyhow!("MLX model {model:?} is not installed, verified and within the current memory budget"))?
            .into()
    } else if auto {
        let automatic = automatic.as_ref().unwrap();
        local::pick_with_runtimes(&memory, &l.inventory.models, &l.inventory.loaded, &l.runtime_models, &l.catalogue, &l.measured, automatic, &crate::mlx_runtime::platform()).chosen.filter(|choice| choice.runtime == "mlx")
    } else {
        None
    };
    if let Some(mut choice) = mlx_choice {
        if run.harness == "codex-app" {
            bail!("MLX models run through Overseer's isolated OpenCode profile; select OpenCode for this local run");
        }
        let config_home = opencode_config_home.as_ref().ok_or_else(|| anyhow!("the local OpenCode profile has no private configuration folder"))?;
        if !choice.installed {
            let acquired = crate::mlx_runtime::acquire(d, &choice.model, "pick", false)?;
            if acquired["needs_confirmation"] == true {
                bail!("{} is ready to download ({} GiB); confirm its first download in Continuity's Local models list", choice.model, sys::gib(acquired["bytes"].as_u64().unwrap_or(0)));
            }
            let fresh = gather(d);
            let fresh_memory = fresh.inventory.memory.clone().ok_or_else(|| anyhow!("memory cannot be read after the model download"))?;
            let fresh_pick = local::pick_with_runtimes(&fresh_memory, &fresh.inventory.models, &fresh.inventory.loaded, &fresh.runtime_models, &fresh.catalogue, &fresh.measured, &settings.pick_options(false), &crate::mlx_runtime::platform());
            choice = fresh_pick.chosen.iter().chain(&fresh_pick.alternatives).find(|candidate| candidate.runtime == "mlx" && candidate.model == choice.model).cloned()
                .ok_or_else(|| anyhow!("{} was downloaded, but it no longer fits the current memory budget", choice.model))?;
        }
        crate::mlx_runtime::start(d, &choice.model)?;
        crate::opencode_bridge::write_config_for(config_home, "mlx", "MLX-LM (local)", std::slice::from_ref(&choice.model), &choice.model, &crate::mlx_runtime::url()?, choice.context)?;
        let model = format!("mlx/{}", choice.model);
        if run.model.as_deref() != Some(&model) {
            d.store.lock().unwrap().conn.execute("UPDATE runs SET model=?2 WHERE id=?1", rusqlite::params![run.id, model])?;
            run.model = Some(model.clone());
        }
        d.emit(Some(&run.task_id), Some(&run.id), "local_model", "daemon", "exact", json!({"model": model, "base": choice.tag, "runtime": choice.runtime, "context": choice.context, "bytes": choice.bytes, "measured": choice.measured, "already_loaded": false, "auto": auto, "budget": choice.budget, "rationale": choice.rationale, "replaced": []}))?;
        return Ok(());
    }
    if !l.inventory.ollama.running {
        // Allowed to, Overseer starts Ollama itself (AC-90); otherwise the run says what is missing.
        if let Err(e) = crate::ollama_install::ensure_running(d) {
            bail!("{e}; a local model cannot run");
        }
        l = gather(d);
    }
    let memory = l.inventory.memory.clone().ok_or_else(|| anyhow!("memory cannot be read ({}), so no model is loaded", l.inventory.memory_error.clone().unwrap_or_default()))?;
    if memory.pressure == Pressure::Critical {
        bail!("the system reports critical memory pressure; nothing may be loaded and no local turn is started");
    }
    let reclaimable = idle::reclaimable(d, &l.inventory.loaded, &run.id)?;
    let fits = |tag: &str, context: u64| l.fit(tag, context, &opts, &reclaimable);
    let eligible = |base: &str| settings.allow_unverified_models || l.catalogue.iter().any(|e| e.tag == base && e.verified_with(&settings.local_harness));
    let base_of = |tag: &str| l.base(tag);
    // The other local agents that are working now, by the tag they run.
    let busy = local_tags_in_use(&d.store.lock().unwrap().runs()?, &run.id, &["starting", "running", "waiting_for_user"]);
    let replaceable = |x: &local::Loaded| reclaimable.contains(&x.tag);
    let automatic_allowed = |base: &str| automatic.as_ref().is_none_or(|options| options.allowed.as_ref().is_none_or(|allowed| allowed.contains(base)));
    // What the pick would be if the copies that can be replaced were unloaded first.
    let pick_now = || -> Result<(String, String, u64)> {
        let automatic = automatic.as_ref().ok_or_else(|| anyhow!("local fallback is off; no local model is selected automatically"))?;
        // A model that is already loaded and may be used is shared before another is loaded.
        for loaded in &l.inventory.loaded {
            if let Some(m) = l.inventory.models.iter().find(|m| m.tag == loaded.tag) {
                let context = loaded.context.unwrap_or(0);
                if automatic_allowed(&m.base) && context >= opts.context_floor && m.capabilities.iter().any(|c| c == "tools") && eligible(&m.base) && fits(&m.tag, context).is_ok() {
                    return Ok((m.tag.clone(), m.base.clone(), context));
                }
            }
        }
        let pick = local::pick(&memory, &l.inventory.models, &l.inventory.loaded, &l.catalogue, &l.measured, automatic);
        if let Some(c) = pick.chosen.clone().filter(|c| c.installed) {
            return Ok((c.tag.clone(), c.tag, c.context));
        }
        let freed: u64 = l.inventory.loaded.iter().filter(|x| replaceable(x)).map(|x| x.size).sum();
        if freed > 0 {
            let mut after = memory.clone();
            after.available = after.available.saturating_add(freed).min(after.total);
            let kept: Vec<local::Loaded> = l.inventory.loaded.iter().filter(|x| !replaceable(x)).cloned().collect();
            if let Some(c) = local::pick(&after, &l.inventory.models, &kept, &l.catalogue, &l.measured, automatic).chosen.filter(|c| c.installed) {
                return Ok((c.tag.clone(), c.tag, c.context));
            }
        }
        // Nothing can be loaded, but a copy that is loaded can be worked on as it is.
        for loaded in &l.inventory.loaded {
            if let Some(m) = l.inventory.models.iter().find(|m| m.tag == loaded.tag) {
                if automatic_allowed(&m.base) && loaded.context.unwrap_or(0) >= opts.context_floor && m.capabilities.iter().any(|c| c == "tools") && eligible(&m.base) {
                    return Ok((m.tag.clone(), m.base.clone(), loaded.context.unwrap_or(0)));
                }
            }
        }
        bail!("no local model that is installed and verified fits the memory budget of {} GiB{}", sys::gib(pick.budget.budget), pick.rejected.first().map(|r| format!(" ({}: {})", r.tag, r.reason)).unwrap_or_default())
    };
    // The model: the one asked for, or the pick.
    let mut again = false;
    // A name without a tag is `latest`, as Ollama lists it.
    let asked = named.as_deref().map(|m| local::canonical(crate::opencode_bridge::tag_of(m)));
    let (tag, base, mut context) = match asked.as_deref() {
        Some(tag) => {
            let model = l.inventory.models.iter().find(|m| m.tag == tag).ok_or_else(|| anyhow!("{tag} is not installed in Ollama"))?;
            if auto && !automatic_allowed(&model.base) {
                again = true;
                pick_now()?
            } else {
                let context = local::named_context(model, &l.inventory.models, &l.catalogue, &opts, |c| fits(tag, c));
                let loaded_as_named = l.inventory.loaded.iter().find(|x| x.tag == tag && x.context.unwrap_or(0) >= opts.context_floor);
                match (context, loaded_as_named) {
                    (Ok(c), _) => (tag.to_string(), model.base.clone(), c),
                    // An active or externally loaded copy can be shared without allocating more memory.
                    (Err(_), Some(copy)) if !replaceable(copy) || !auto => (tag.to_string(), model.base.clone(), copy.context.unwrap_or(0)),
                    (Err(_), _) if auto => {
                        again = true;
                        pick_now()?
                    }
                    (Err(e), _) => return Err(e),
                }
            }
        }
        None => pick_now()?,
    };
    // Reuse of a resident copy can bypass the load guard, but never the model's context limits.
    local::validate_context(&tag, context, &l.inventory.models, &l.catalogue, &opts)?;
    let mut run_tag = local::ensure_tag(&l.inventory.models, &tag, &base, context)?;
    let mut already = l.inventory.loaded.iter().any(|x| x.tag == run_tag && x.context.unwrap_or(0) >= context);
    let mut unloaded: Vec<String> = Vec::new();
    if !already {
        // Reuse an existing context alias of the chosen model.
        if let Some(copy) = l.inventory.loaded.iter().find(|x| base_of(&x.tag) == base && x.context.unwrap_or(0) >= context.min(opts.context_floor)) {
            run_tag = copy.tag.clone();
            context = context.min(copy.context.unwrap_or(context));
            already = true;
            again = false;
        } else {
            // Check expiry and active users again after creating a tag. Memory
            // approval alone does not establish that a short alias may be replaced.
            for copy in l.replacements(&base, opts.context_floor, &l.inventory.loaded, &reclaimable)? {
                let loaded = local::loaded()?;
                if base_of(&copy.tag) != base && local::approve(&tag, context, &l.inventory.models, &loaded, &l.catalogue, &l.measured, &opts).is_ok() {
                    break;
                }
                let idle = idle::reclaimable(d, &loaded, &run.id)?;
                let candidates = l.replacements(&base, opts.context_floor, &loaded, &idle)?;
                if !candidates.iter().any(|x| x.tag == copy.tag && x.context == copy.context) {
                    continue;
                }
                local::unload(&copy.tag)?;
                local::note_unloaded(&d.store.lock().unwrap().conn, &copy.tag);
                unloaded.push(copy.tag.clone());
                d.emit(Some(&run.task_id), Some(&run.id), "local_load", "daemon", "exact", json!({"tag": copy.tag, "unloaded": true, "why": "replaced by a copy that fits the memory there is now", "replaced_by": run_tag}))?;
            }
        }
    }
    // What the run's model was before, in words, for the note.
    let before = chosen_before.as_ref().map(|(m, c, _)| (base_of(crate::opencode_bridge::tag_of(m)), *c));
    // The guard, on fresh numbers.
    let fresh = if unloaded.is_empty() { None } else { Some(gather(d)) };
    let l = fresh.as_ref().unwrap_or(&l);
    let approved = if already {
        let copy = l.inventory.loaded.iter().find(|x| x.tag == run_tag).ok_or_else(|| anyhow!("{run_tag} is no longer loaded"))?;
        let mem = sys::memory()?;
        if mem.pressure == Pressure::Critical {
            bail!("the system reports critical memory pressure; no local turn is started");
        }
        json!({"tag": run_tag, "base": base, "context": context, "bytes": copy.size, "measured": true, "already_loaded": true, "budget": local::budget(&mem, &opts, copy.size)})
    } else {
        let loaded = local::loaded()?;
        if loaded.iter().any(|x| x.tag == run_tag || l.base(&x.tag) == base) {
            bail!("{base} changed while preparing its context window. Choose the model again.");
        }
        local::approve(&run_tag, context, &l.inventory.models, &loaded, &l.catalogue, &l.measured, &opts).or_else(|_| local::approve(&tag, context, &l.inventory.models, &loaded, &l.catalogue, &l.measured, &opts))?
    };
    if !already {
        let memory = sys::memory()?;
        let loaded = local::load_guarded(&run_tag, context, local::headroom(memory.total, opts.headroom), &format!("{}m", settings.ollama_idle_minutes));
        let after = gather(d);
        d.emit(Some(&run.task_id), Some(&run.id), "local_load", "daemon", "exact", json!({"tag": tag, "run_tag": run_tag, "context": context, "approved": approved, "memory_before": {"available": memory.available, "pressure": memory.pressure}, "memory_after": after.inventory.memory.as_ref().map(|m| json!({"available": m.available, "pressure": m.pressure})), "measured": after.inventory.loaded.iter().find(|x| x.tag == run_tag), "error": loaded.as_ref().err().map(|e| e.to_string())}))?;
        loaded?;
        local::note_loaded(&d.store.lock().unwrap().conn, &run_tag, now());
        // Ollama can grant a smaller window than requested. Do not advertise
        // more tokens than this copy actually has, or raise our memory budget.
        if let Some(copy) = after.inventory.loaded.iter().find(|m| m.tag == run_tag) {
            context = context.min(copy.context.unwrap_or(context));
        }
        if let Err(error) = local::validate_context(&tag, context, &l.inventory.models, &l.catalogue, &opts) {
            // The launch failure handler needs the actual alias to release our
            // copy, while leaving copies still in use by another agent alone.
            run.model = Some(format!("ollama/{run_tag}"));
            return Err(error);
        }
    }
    idle::cancel(&d.store.lock().unwrap().conn, &run_tag)?;
    let mut tags: Vec<String> = l.inventory.models.iter().filter(|m| m.capabilities.iter().any(|c| c == "tools")).map(|m| m.tag.clone()).collect();
    if !tags.contains(&run_tag) {
        tags.push(run_tag.clone());
    }
    if let Some(config_home) = opencode_config_home {
        crate::opencode_bridge::write_config(&config_home, &tags, &run_tag, &local::ollama_url()?, context)?;
    }
    let model = if run.harness == "codex-app" { run_tag.clone() } else { format!("ollama/{run_tag}") };
    let note = (again && Some(&model) != named.as_ref()).then(|| {
        let instead = match before.clone() {
            Some((b, c)) if b == base && c > 0 => format!("a {}k context", c / 1024),
            Some((b, _)) => b,
            None => named.clone().unwrap_or_default(),
        };
        format!("Memory is tighter now ({} GiB available). This turn uses {} at a {}k context instead of {}.", sys::gib(memory.available), base, context / 1024, instead)
    });
    if run.model.as_deref() != Some(model.as_str()) {
        d.store.lock().unwrap().conn.execute("UPDATE runs SET model=?2 WHERE id=?1", rusqlite::params![run.id, model])?;
        run.model = Some(model.clone());
    }
    d.emit(Some(&run.task_id), Some(&run.id), "local_model", "daemon", "exact", json!({"model": model, "base": base, "context": context, "bytes": approved["bytes"], "measured": approved["measured"], "already_loaded": already, "auto": auto, "budget": approved["budget"], "replaced": unloaded}))?;
    if let Some(text) = note {
        d.emit(Some(&run.task_id), Some(&run.id), "output", "daemon", "exact", json!({"role": "system", "text": text, "continuity": true}))?;
    }
    // Local agents on one model share it; Ollama takes their requests in turn.
    let ahead = busy.iter().filter(|t| **t == run_tag).count();
    if ahead > 0 {
        let text = format!("Queued behind {ahead} local agent{}: they share one loaded model.", if ahead == 1 { "" } else { "s" });
        d.emit(Some(&run.task_id), Some(&run.id), "local_queue", "daemon", "exact", json!({"behind": ahead, "model": model}))?;
        d.emit(Some(&run.task_id), Some(&run.id), "output", "daemon", "exact", json!({"role": "system", "text": text, "continuity": true}))?;
    }
    Ok(())
}

// ------------------------------------------------------------------ protocol

pub fn handles(method: &str) -> bool {
    crate::downloads::handles(method) || crate::handoff::handles(method) || crate::ollama_install::handles(method) || crate::mlx_runtime::handles(method) || matches!(method, "connection.status" | "connection.check" | "continuity.status" | "continuity.ui" | "continuity.notice" | "continuity.prefetch_offer" | "local.models" | "settings.get" | "settings.set" | "settings.account.set" | "settings.local_model.set" | "local.inventory" | "local.pick" | "local.approve" | "local.catalogue" | "local.load" | "local.unload")
}

pub fn dispatch(d: &Arc<Daemon>, method: &str, p: &Value) -> Result<Value> {
    if crate::downloads::handles(method) {
        return crate::downloads::dispatch(d, method, p);
    }
    if crate::handoff::handles(method) {
        return crate::handoff::dispatch(d, method, p);
    }
    if crate::ollama_install::handles(method) {
        return crate::ollama_install::dispatch(d, method, p);
    }
    if crate::mlx_runtime::handles(method) {
        return crate::mlx_runtime::dispatch(d, method, p);
    }
    Ok(match method {
        "connection.status" => json!({"status": status(), "enabled": settings().enabled}),
        "connection.check" => {
            shared()?.force = true;
            // Two readings, so a real change is applied before the answer is given.
            tick(d)?;
            json!({"status": tick(d)?, "enabled": settings().enabled})
        }
        "settings.get" => json!({"settings": settings(), "defaults": Settings::default()}),
        "settings.set" => {
            let before = settings();
            let next = mutate_settings(d, |current| current.merged(&p["values"]))?;
            crate::downloads::download_authority_changed(
                d,
                before.allow_model_downloads,
                next.allow_model_downloads,
            );
            json!({"settings": next})
        }
        "settings.account.set" => {
            let params = p.as_object().ok_or_else(|| anyhow!("account settings require id and allowed"))?;
            if params.keys().any(|key| key != "id" && key != "allowed") {
                bail!("account settings accept only id and allowed");
            }
            let id = p["id"].as_str().filter(|id| !id.is_empty())
                .ok_or_else(|| anyhow!("account id must be a nonempty string"))?;
            let allowed = p["allowed"].as_bool().ok_or_else(|| anyhow!("allowed must be a boolean"))?;
            let next = mutate_settings(d, |mut current| {
                d.profile(id)?;
                if allowed {
                    current.excluded_profiles.retain(|excluded| excluded != id);
                } else if !current.excluded_profiles.iter().any(|excluded| excluded == id) {
                    current.excluded_profiles.push(id.to_string());
                }
                Ok(current)
            })?;
            json!({"settings": next})
        }
        "settings.local_model.set" => {
            let params = p.as_object().ok_or_else(|| anyhow!("local model settings require tag and allowed"))?;
            if params.keys().any(|key| key != "tag" && key != "allowed") {
                bail!("local model settings accept only tag and allowed");
            }
            let tag = p["tag"].as_str().filter(|tag| !tag.is_empty())
                .ok_or_else(|| anyhow!("model tag must be a nonempty string"))?;
            if tag.len() > 120 || tag.contains(char::is_whitespace) {
                bail!("model tag is invalid: {tag:?}");
            }
            let allowed = p["allowed"].as_bool().ok_or_else(|| anyhow!("allowed must be a boolean"))?;
            // `None` means every currently eligible model. Materialize the current visible model
            // universe before the first exclusion so unchecking one does not accidentally uncheck all.
            let local = gather(d);
            let known: Vec<String> = local.catalogue.iter().map(|model| model.tag.clone())
                .chain(local.inventory.models.iter().map(|model| model.base.clone()))
                .collect::<BTreeSet<_>>().into_iter().collect();
            let next = mutate_settings(d, |mut current| {
                if current.allowed_local_models.is_none() {
                    if allowed {
                        return Ok(current);
                    }
                    current.allowed_local_models = Some(known.clone());
                }
                let models = current.allowed_local_models.as_mut().unwrap();
                if allowed {
                    if !models.iter().any(|saved| saved == tag) {
                        models.push(tag.to_string());
                    }
                } else {
                    models.retain(|saved| saved != tag);
                }
                current.validate()?;
                Ok(current)
            })?;
            json!({"settings": next})
        }
        "continuity.notice" => {
            if p["dismiss"].as_bool().unwrap_or(false) {
                meta_set(d, "continuity.notice_shown", &now().to_string())?;
            }
            let shown = meta_get(d, "continuity.notice_shown").and_then(|v| v.parse::<i64>().ok());
            let s = settings();
            json!({"show": s.enabled && shown.is_none(), "shown_ms": shown, "enabled": s.enabled, "allow_model_downloads": s.allow_model_downloads, "allow_ollama_install": s.allow_ollama_install})
        }
        "continuity.ui" => ui(d)?,
        "local.models" => local_models(d)?,
        // Offered once, when downloads are first allowed: keep the best-fitting model downloaded (AC-89).
        "continuity.prefetch_offer" => {
            if p["dismiss"].as_bool().unwrap_or(false) {
                meta_set(d, "continuity.prefetch_offered", &now().to_string())?;
            }
            let s = settings();
            let offered = meta_get(d, "continuity.prefetch_offered").and_then(|v| v.parse::<i64>().ok());
            let pick = pick_value(d).ok().map(|v| v["pick"]["chosen"].clone()).filter(|c| !c.is_null());
            json!({"show": s.allow_model_downloads && !s.prefetch && offered.is_none() && pick.is_some(), "offered_ms": offered, "prefetch": s.prefetch,
                   "model": pick.as_ref().map(|c| c["tag"].clone()), "download_bytes": pick.as_ref().and_then(|c| c["download_bytes"].as_u64().or_else(|| if c["installed"] == true { Some(0) } else { None }))})
        }
        "local.inventory" => serde_json::to_value(gather(d).inventory)?,
        "local.pick" => pick_value(d)?,
        "local.approve" => approve(d, p["tag"].as_str().ok_or_else(|| anyhow!("missing string parameter tag"))?, p["context"].as_u64().ok_or_else(|| anyhow!("missing number parameter context"))?)?,
        "local.catalogue" => json!({"models": local::catalogue(), "harness": settings().local_harness}),
        "local.load" => load(d, p["tag"].as_str().ok_or_else(|| anyhow!("missing string parameter tag"))?, p["context"].as_u64().ok_or_else(|| anyhow!("missing number parameter context"))?)?,
        "local.unload" => {
            let _gate = idle::GATE.lock().unwrap();
            let tag = p["tag"].as_str().ok_or_else(|| anyhow!("missing string parameter tag"))?;
            local::unload(tag)?;
            local::note_unloaded(&d.store.lock().unwrap().conn, tag);
            d.emit(None, None, "local_load", "daemon", "exact", json!({"tag": tag, "unloaded": true}))?;
            json!({"unloaded": tag})
        }
        "continuity.status" => {
            let s = settings();
            let shown = meta_get(d, "continuity.notice_shown").is_some();
            let memory = sys::memory();
            let budget = memory.as_ref().ok().map(|m| local::budget(m, &s.pick_options(false), 0));
            let picked = pick_value(d);
            json!({
                "connection": status(),
                "settings": s,
                "notice_shown": shown,
                "memory": memory.as_ref().ok(),
                "memory_error": memory.as_ref().err().map(|e| e.to_string()),
                "budget": budget,
                "pick": picked.as_ref().ok().map(|v| v["pick"]["chosen"].clone()),
                "pick_error": picked.as_ref().err().map(|e| e.to_string()),
                "rejected": picked.as_ref().ok().map(|v| v["pick"]["rejected"].clone()),
                "ollama": picked.as_ref().ok().map(|v| v["ollama"].clone()),
                "mlx": crate::mlx_runtime::status(d),
                "new_agents": status().map(|st| crate::handoff::new_agents(d, &st)),
            })
        }
        other => bail!("unknown method {other}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sys(state: SystemNet) -> SystemAnswer {
        SystemAnswer { state, detail: "test".into() }
    }
    fn ok() -> Probe {
        Probe { ok: true, reason: "answered 200".into() }
    }
    fn fail(reason: &str) -> Probe {
        Probe { ok: false, reason: reason.into() }
    }
    fn baseline(name: Probe, ip: Probe) -> Baseline {
        Baseline { by_name: name, by_ip: ip }
    }
    fn probes(openai: Probe, anthropic: Probe) -> BTreeMap<String, Probe> {
        BTreeMap::from([("openai".to_string(), openai), ("anthropic".to_string(), anthropic)])
    }
    fn using(providers: &[&str]) -> Evidence {
        Evidence { in_use: providers.iter().map(|p| p.to_string()).collect(), ..Default::default() }
    }

    #[test]
    fn the_decision_table() {
        let up = baseline(ok(), ok());
        let none = Evidence::default();
        // The system says there is no network: offline at once, no probe needed.
        let d = decide(&sys(SystemNet::NoNetwork), None, &BTreeMap::new(), true, &none);
        assert_eq!((d.state, d.reason.as_str(), d.acts_offline), (Conn::Offline, "no network (system)", true));
        // Connected, but the baseline fails: offline, and the reason says which way.
        let d = decide(&sys(SystemNet::Connected), Some(&baseline(fail("dns"), ok())), &probes(fail("dns"), fail("dns")), true, &none);
        assert_eq!((d.state, d.reason.as_str()), (Conn::Offline, "no working connection (DNS is not answering)"));
        let d = decide(&sys(SystemNet::Connected), Some(&baseline(fail("tls"), fail("tls"))), &BTreeMap::new(), true, &none);
        assert_eq!(d.reason, "no working connection (captive portal)");
        let d = decide(&sys(SystemNet::Connected), Some(&baseline(fail("connect"), fail("timeout"))), &BTreeMap::new(), true, &none);
        assert_eq!(d.reason, "no working connection (no route to the internet)");
        // One provider fails: degraded, and it is named.
        let d = decide(&sys(SystemNet::Connected), Some(&up), &probes(fail("connect"), ok()), true, &none);
        assert_eq!((d.state, d.reason.as_str(), d.unreachable.clone(), d.acts_offline), (Conn::Degraded, "OpenAI unreachable", vec!["openai".to_string()], false));
        assert_eq!(d.providers["anthropic"].reachable, Some(true));
        // Every provider fails while the internet works: degraded, and the policy acts as offline.
        let d = decide(&sys(SystemNet::Connected), Some(&up), &probes(fail("connect"), fail("timeout")), true, &none);
        assert_eq!((d.state, d.reason.as_str(), d.acts_offline), (Conn::Degraded, "Claude and OpenAI unreachable", true));
        // Everything answers.
        let d = decide(&sys(SystemNet::Connected), Some(&up), &probes(ok(), ok()), true, &none);
        assert_eq!((d.state, d.reason.as_str()), (Conn::Online, "connected"));
        // An unknown system answer does not decide anything by itself.
        assert_eq!(decide(&sys(SystemNet::Unknown), Some(&up), &probes(ok(), ok()), true, &none).state, Conn::Online);
    }

    #[test]
    fn the_agents_are_evidence_too() {
        let up = baseline(ok(), ok());
        // The hosts answer, but the agents keep getting 529 from one provider: an outage.
        let mut e = using(&["anthropic"]);
        e.network.insert("anthropic".into(), 2);
        e.outage.insert("anthropic".into(), 2);
        let d = decide(&sys(SystemNet::Connected), Some(&up), &probes(ok(), ok()), true, &e);
        assert_eq!((d.state, d.reason.as_str()), (Conn::Degraded, "Claude unreachable"));
        assert_eq!(d.providers["anthropic"], Health { reachable: Some(false), reason: "outage".into(), source: "agents".into() });
        // One such error is not yet an outage.
        e.outage.insert("anthropic".into(), 1);
        assert_eq!(decide(&sys(SystemNet::Connected), Some(&up), &probes(ok(), ok()), true, &e).state, Conn::Online);
        // Probes off: one provider's agents failing is degraded.
        let mut e = using(&["openai", "anthropic"]);
        e.network.insert("openai".into(), 1);
        let d = decide(&sys(SystemNet::Connected), None, &BTreeMap::new(), false, &e);
        assert_eq!((d.state, d.reason.as_str()), (Conn::Degraded, "OpenAI unreachable"));
        assert_eq!(d.providers["anthropic"].reachable, None, "unknown stays unknown");
        // Probes off and every provider in use fails on connection errors: offline.
        e.network.insert("anthropic".into(), 3);
        let d = decide(&sys(SystemNet::Connected), None, &BTreeMap::new(), false, &e);
        assert_eq!((d.state, d.reason.as_str()), (Conn::Offline, "all agents lost their connection"));
        // The same with a provider that answers with failures of its own is an outage, not offline.
        e.outage.insert("anthropic".into(), 3);
        e.outage.insert("openai".into(), 1);
        assert_eq!(decide(&sys(SystemNet::Connected), None, &BTreeMap::new(), false, &e).state, Conn::Degraded);
    }

    #[test]
    fn connection_settings_reader_preserves_defaults_validation_and_exclusions() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        assert_eq!(load_settings_with_conn(&conn), Settings::default(), "same unavailable-table fallback as the daemon reader");
        conn.execute_batch("CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT)").unwrap();
        assert_eq!(load_settings_with_conn(&conn), Settings::default());
        for raw in ["broken json", "{\"enabled\":\"wrong type\"}", "{\"unknownSetting\":true}"] {
            conn.execute("INSERT INTO meta(key,value) VALUES('continuity.settings',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [raw]).unwrap();
            assert_eq!(load_settings_with_conn(&conn), Settings::default());
        }
        conn.execute("UPDATE meta SET value=?1 WHERE key='continuity.settings'", [json!({"excludedProfiles":["system-codex"]}).to_string()]).unwrap();
        let settings=load_settings_with_conn(&conn);
        assert!(!settings.allows_profile("system-codex"));assert!(settings.allows_profile("other"));
        // Keys a setting no longer has (the removed `returnOnline`, any other unknown key) are
        // ignored and the rest of the stored settings stay; the stored text is left as it was.
        for old in [json!({"returnOnline":"stay","localFallbackEnabled":false}), json!({"someRemovedSetting":{"nested":1},"localFallbackEnabled":false})] {
            conn.execute("UPDATE meta SET value=?1 WHERE key='continuity.settings'", [old.to_string()]).unwrap();
            let settings = load_settings_with_conn(&conn);
            assert!(!settings.local_fallback_enabled, "{old}");
            assert_eq!(settings, Settings { local_fallback_enabled: false, ..Settings::default() }, "{old}");
            let stored: String = conn.query_row("SELECT value FROM meta WHERE key='continuity.settings'", [], |r| r.get(0)).unwrap();
            assert_eq!(stored, old.to_string(), "nothing stored is rewritten");
        }
        // A change still refuses a key that is not a setting.
        assert!(Settings::default().merged(&json!({"returnOnline":"stay"})).is_err());
    }

    #[test]
    fn settings_defaults_are_the_owners_decisions() {
        let s = Settings::default();
        assert!(s.enabled, "Continuity is on by default");
        assert!(s.local_fallback_enabled, "local fallback is available by default");
        assert_eq!(s.allowed_local_models, None, "the initial policy allows every eligible model");
        assert_eq!(s.provider_order, ["openai", "anthropic"]);
        assert!(!s.allow_model_downloads && !s.allow_ollama_install, "downloads and the install are off until asked");
        assert!(s.prefetch, "prefetch is on by default and acts only once downloads are allowed");
        assert_eq!((s.ram_ceiling_percent, s.retry_for_hours, s.stall_seconds, s.context_target, s.context_floor), (40, 36, 90, 65536, 16384));
        assert_eq!(s.local_harness.as_str(), "opencode");
        s.validate().unwrap();
        let keys: Vec<String> = serde_json::to_value(&s).unwrap().as_object().unwrap().keys().cloned().collect();
        assert_eq!(keys.len(), 22);
        assert!(s.limit_log && keys.contains(&"limitLog".to_string()), "the local limit log is on by default (PR #768)");
        assert!(!keys.contains(&"returnOnline".to_string()), "Overseer leaves a local model by itself; there is no setting");
        assert!(s.excluded_profiles.is_empty(), "new accounts are allowed by default");
        assert!(keys.contains(&"excludedProfiles".to_string()));
        assert!(keys.contains(&"localFallbackEnabled".to_string()));
        assert!(keys.contains(&"allowedLocalModels".to_string()));
        assert!(keys.contains(&"ramCeilingPercent".to_string()) && keys.contains(&"allowModelDownloads".to_string()));
    }

    #[test]
    fn out_of_range_settings_are_refused_with_the_reason() {
        let s = Settings::default();
        let refused = |values: Value| s.merged(&values).unwrap_err().to_string();
        assert_eq!(refused(json!({"ramCeilingPercent": 60})), "ramCeilingPercent must be between 10 and 50 percent (one model never takes more than half of the memory); 60 was refused");
        assert!(refused(json!({"retryForHours": 48})).contains("the owner's limit is 36 hours"));
        assert!(refused(json!({"contextFloor": 32768, "contextTarget": 16384})).contains("it cannot be under the floor"));
        assert!(refused(json!({"returnOnline": "offer"})).contains("returnOnline is not a Continuity setting"));
        assert!(refused(json!({"localHarness": "claude"})).contains("opencode or codex"));
        assert!(refused(json!({"providerOrder": ["openai", "local"]})).contains("local is always last"));
        assert!(refused(json!({"providerOrder": ["openai", "openai"]})).contains("twice"));
        assert!(refused(json!({"registry": "http://mirror.example"})).contains("https"));
        assert!(refused(json!({"ramHeadroomGiB": 0.5})).contains("between 1 and 1024"));
        assert!(refused(json!({"stallSeconds": 5})).contains("between 30 and 3600"));
        assert_eq!(refused(json!({"turbo": true})), "turbo is not a Continuity setting");
        assert!(refused(json!({"enabled": "yes"})).contains("wrong type"));
        assert!(refused(json!([1, 2])).contains("must be an object"));
        // A refused change changes nothing; an accepted one changes only what was named.
        let next = s.merged(&json!({"ramCeilingPercent": 50, "enabled": false, "preferredModels": ["qwen3-coder:30b"], "ramHeadroomGiB": 8})).unwrap();
        assert_eq!((next.ram_ceiling_percent, next.enabled, next.ram_headroom_gib, next.retry_for_hours), (50, false, Some(8.0), 36));
        assert_eq!(next.pick_options(false).headroom, Some(8 * GIB));
        assert_eq!(s.merged(&json!({"ramHeadroomGiB": null})).unwrap().ram_headroom_gib, None);
        assert!(refused(json!({"allowedLocalModels": ["bad model"]})).contains("model tag"));
    }

    #[test]
    fn automatic_local_policy_distinguishes_default_empty_and_off() {
        let s = Settings::default();
        assert!(s.automatic_pick_options(false).is_some());
        assert_eq!(s.automatic_pick_options(false).unwrap().allowed, None);

        let empty = s.merged(&json!({"allowedLocalModels": []})).unwrap();
        assert_eq!(empty.automatic_pick_options(false).unwrap().allowed, Some(BTreeSet::new()));

        let chosen = s.merged(&json!({"allowedLocalModels": ["qwen3-coder:30b", "removed:model"]})).unwrap();
        assert_eq!(chosen.automatic_pick_options(false).unwrap().allowed, Some(BTreeSet::from(["qwen3-coder:30b".into(), "removed:model".into()])));

        let off = s.merged(&json!({"localFallbackEnabled": false})).unwrap();
        assert!(off.automatic_pick_options(false).is_none());
    }

    #[test]
    fn providers_are_named_for_people() {
        assert_eq!(names(&["openai".into()]), "OpenAI");
        assert_eq!(names(&["openai".into(), "anthropic".into()]), "Claude and OpenAI");
    }
}

#[cfg(test)]
mod automatic_account_tests {
    use super::*;
    #[test]
    fn new_accounts_default_to_allowed_and_exclusions_round_trip() {
        let original = Settings::default();
        assert!(original.allows_profile("new-account"));
        let changed = original.merged(&json!({"excludedProfiles":["disabled-account"]})).unwrap();
        assert!(!changed.allows_profile("disabled-account"));
        assert!(changed.allows_profile("new-account"));
        let restored: Settings = serde_json::from_value(serde_json::to_value(changed).unwrap()).unwrap();
        assert!(!restored.allows_profile("disabled-account"));
        assert!(original.merged(&json!({"excludedProfiles":["invalid account"]})).is_err());
    }
}
