//! Opt-in, daemon-owned audio cues. No playback occurs while disabled.
use crate::daemon::Daemon;
use crate::paths;
use crate::store::Event;
use anyhow::{anyhow, Result};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

const KEYS: &[&str] = &[
    "agent_queued",
    "agent_started",
    "agent_resumed",
    "agent_progress",
    "agent_complete",
    "agent_stopped",
    "agent_needs_attention",
    "agent_failed",
    "agent_unblocked",
    "review_ready",
    "delivery_ready",
    "verification_passed",
];
const DEFAULT_KEYS: &[&str] = &["agent_started", "agent_complete", "agent_needs_attention"];
const MANIFEST: &str = include_str!("../assets/reactor/manifest.json");

/// The two built-in voices (AC-327): the Overseer pack (its tones, `assets/reactor`, the only
/// audio files Overseer ships) and System voice (macOS speech; no files). System voice is a pack
/// (`voice_pack::system_pack`): chosen, it says the twelve lines through the twelve-line path.
/// Every other voice is a local pack folder that describes itself (`voice_pack.rs`).
#[derive(Clone, Copy, PartialEq, Eq)]
enum Track {
    Reactor,
    System,
}

impl Track {
    fn name(self) -> &'static str {
        match self {
            Self::Reactor => "reactor",
            Self::System => "system",
        }
    }

    fn parse(name: &str) -> Result<Self> {
        match name {
            "reactor" => Ok(Self::Reactor),
            "system" => Ok(Self::System),
            _ => Err(anyhow!("unknown audio track; the built-in voices are reactor (Overseer) and system")),
        }
    }

    /// A stored track. Any other stored value (an unknown or removed track such as `commander`)
    /// is the Overseer pack; nothing stored is rewritten and no folder is touched.
    fn stored(name: &str) -> Self {
        Self::parse(name).unwrap_or(Self::Reactor)
    }
}

#[derive(Clone)]
struct Selection {
    track: Track,
    voice: String,
}

/// How a queued cue is produced: an Overseer tone, or the active From-folder twelve-line pack. A pack cue carries no stale path; the player resolves the key against the currently
/// selected source when the cue finally runs, so a source switch or folder loss while it waited
/// never plays an escaping or stale file.
#[derive(Clone)]
enum Playback {
    /// An Overseer tone for the key, whichever voice is chosen: `audio.preview`, Voice Mode's cues,
    /// and the live loop while the Overseer pack is the voice.
    Tone,
    Pack,
    SwarmInitiation(String),
    SwarmCompletion(String),
    /// A preview of one added voice pack's line, whether or not it is on (AC-327).
    VoicePack(String),
}

struct Cue {
    key: &'static str,
    preview: bool,
    playback: Playback,
}

impl Cue {
    /// The Voice arbiter hold budget for this cue, by its source (a folder clip can run longer than
    /// a Reactor blip, so it reserves more of the floor).
    fn cue_ms(&self) -> u64 {
        match &self.playback {
            Playback::Tone => 600,
            Playback::Pack | Playback::SwarmInitiation(_) | Playback::SwarmCompletion(_) | Playback::VoicePack(_) => 3000,
        }
    }
}

/// Starts and completions (agent or Swarm) use the routine lane; the other eight twelve-line keys,
/// and the Overseer tones' broad attention cue, use the urgent lane so a routine burst cannot displace them.
fn is_routine(key: &str) -> bool {
    matches!(
        key,
        "agent_started"
            | "agent_complete"
            | "swarm_initiated"
            | "swarm_complete"
            | "agent_queued"
            | "agent_resumed"
            | "agent_progress"
            | "agent_stopped"
            | "agent_unblocked"
            | "review_ready"
            | "delivery_ready"
            | "verification_passed"
    )
}

struct Runtime {
    enabled: AtomicBool,
    routine: mpsc::Sender<Cue>,
    urgent: mpsc::Sender<Cue>,
}

impl Runtime {
    fn enqueue(&self, key: &'static str, preview: bool, playback: Playback) -> bool {
        let lane = if is_routine(key) {
            &self.routine
        } else {
            &self.urgent
        };
        lane.try_send(Cue {
            key,
            preview,
            playback,
        })
        .is_ok()
    }
}

static RUNTIME: OnceLock<Runtime> = OnceLock::new();

fn test_sink() -> bool {
    crate::test_hooks::var_os("OVERSEER_TEST_AUDIO_LOG").is_some()
}

fn player(path: &str) -> bool {
    // A test can take the players away to stand in for a platform without them.
    crate::test_hooks::var_os("OVERSEER_TEST_AUDIO_UNAVAILABLE").is_none()
        && cfg!(target_os = "macos")
        && Path::new(path).exists()
}

fn reactor_available() -> bool {
    test_sink() || player("/usr/bin/afplay")
}

fn system_available() -> bool {
    test_sink() || player("/usr/bin/say")
}

fn meta(conn: &rusqlite::Connection, key: &str) -> Result<Option<String>> {
    Ok(conn
        .query_row("SELECT value FROM meta WHERE key=?1", [key], |r| r.get(0))
        .optional()?)
}

fn stored_enabled(d: &Arc<Daemon>) -> Result<bool> {
    let store = d.store.lock().unwrap();
    Ok(meta(&store.conn, "audio.reactor.enabled")?.as_deref() == Some("1"))
}

fn selection(d: &Arc<Daemon>) -> Result<Selection> {
    let store = d.store.lock().unwrap();
    let track = Track::stored(&meta(&store.conn, "audio.track")?.unwrap_or_else(|| "reactor".into()));
    let voice = meta(&store.conn, "audio.system_voice")?.unwrap_or_default();
    Ok(Selection { track, voice })
}

fn playback_available(selected: &Selection) -> bool {
    match selected.track {
        Track::Reactor => reactor_available(),
        Track::System => system_available(),
    }
}

pub fn get(d: &Arc<Daemon>) -> Result<Value> {
    let selected = selection(d)?;
    Ok(json!({
        "enabled": stored_enabled(d)?,
        "available": playback_available(&selected),
        "track": selected.track.name(),
        "voice": selected.voice,
        "pack": "reactor",
        "keys": KEYS,
        "default_keys": DEFAULT_KEYS,
        "manifest": serde_json::from_str::<Value>(MANIFEST)?,
    }))
}

pub fn set(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    if p.get("enabled").is_none() && p.get("track").is_none() && p.get("voice").is_none() {
        return Err(anyhow!("provide enabled, track, or voice"));
    }
    let enabled = match p.get("enabled") {
        Some(value) => value
            .as_bool()
            .ok_or_else(|| anyhow!("enabled must be a boolean"))?,
        None => stored_enabled(d)?,
    };
    let mut selected = selection(d)?;
    if let Some(value) = p.get("track") {
        selected.track = Track::parse(
            value
                .as_str()
                .ok_or_else(|| anyhow!("track must be a string"))?,
        )?;
    }
    if let Some(value) = p.get("voice") {
        selected.voice = value
            .as_str()
            .ok_or_else(|| anyhow!("voice must be a string"))?
            .to_string();
        if !selected.voice.is_empty()
            && !test_sink()
            && !installed_voices()?
                .iter()
                .any(|(name, _)| name == &selected.voice)
        {
            return Err(anyhow!("system voice is not installed"));
        }
    }
    if enabled && !playback_available(&selected) {
        return Err(anyhow!("selected audio track is unavailable on this Mac"));
    }
    {
        let store = d.store.lock().unwrap();
        let transaction = store.conn.unchecked_transaction()?;
        for (key, value) in [
            ("audio.reactor.enabled", if enabled { "1" } else { "0" }),
            ("audio.track", selected.track.name()),
            ("audio.system_voice", selected.voice.as_str()),
        ] {
            transaction.execute("INSERT INTO meta(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key, value])?;
        }
        // Choosing a built-in voice is the one Voice pack choice (AC-327): it replaces a local pack.
        if p.get("track").is_some() {
            transaction.execute("INSERT INTO meta(key,value) VALUES(?1,'builtin') ON CONFLICT(key) DO UPDATE SET value='builtin'", [crate::audio_pack::SOURCE_KEY])?;
        }
        transaction.commit()?;
    }
    if let Some(runtime) = RUNTIME.get() {
        runtime.enabled.store(enabled, Ordering::Relaxed);
    }
    get(d)
}

fn installed_voices() -> Result<Vec<(String, String)>> {
    if !player("/usr/bin/say") {
        return Err(anyhow!("macOS system speech is unavailable"));
    }
    let output = std::process::Command::new("/usr/bin/say")
        .args(["-v", "?"])
        .output()?;
    if !output.status.success() {
        return Err(anyhow!("could not list system voices"));
    }
    let mut voices = Vec::new();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let fields: Vec<&str> = line
            .split('#')
            .next()
            .unwrap_or("")
            .split_whitespace()
            .collect();
        if fields.len() < 2 {
            continue;
        }
        voices.push((
            fields[..fields.len() - 1].join(" "),
            fields[fields.len() - 1].to_string(),
        ));
    }
    Ok(voices)
}

pub fn voices() -> Result<Value> {
    Ok(json!(installed_voices()?
        .into_iter()
        .map(|(name, locale)| json!({"name":name,"locale":locale}))
        .collect::<Vec<_>>()))
}

pub fn preview(_d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    let key = p["key"]
        .as_str()
        .ok_or_else(|| anyhow!("key must be a string"))?;
    let selected = KEYS
        .iter()
        .copied()
        .find(|candidate| *candidate == key)
        .ok_or_else(|| anyhow!("unknown audio cue"))?;
    // The built-in tones, whichever voice is chosen: a voice pack's own lines (System voice's
    // included) are previewed through `audio.voice_pack.preview`.
    if !reactor_available() {
        return Err(anyhow!("selected audio track is unavailable"));
    }
    if !enqueue(selected, true, Playback::Tone) {
        return Err(anyhow!("audio is busy; try the preview again"));
    }
    Ok(json!({"queued": true, "key": selected}))
}

/// Preview one canonical line of the active From-folder twelve-line pack (`audio.pack.preview`).
/// A preview is an explicit owner action, so it works while Audio Mode is off and bypasses the
/// enabled gate, but it still respects the Voice arbiter and plays only through the selected pack.
pub fn pack_preview(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    let key = p["key"]
        .as_str()
        .ok_or_else(|| anyhow!("key must be a string"))?;
    // Resolve now so an unavailable or invalid pack is reported to the UI rather than queued.
    let resolved = crate::audio_pack::preview_file(d, key)?;
    // Keep a &'static key for the queue; `resolved` proves the pack is playable right now.
    let canonical = crate::audio_pack::KEYS
        .iter()
        .copied()
        .find(|k| *k == key)
        .ok_or_else(|| anyhow!("unknown audio key"))?;
    drop(resolved);
    if !enqueue(canonical, true, Playback::Pack) {
        return Err(anyhow!("audio is busy; try the preview again"));
    }
    Ok(json!({"queued": true, "key": canonical}))
}

/// Preview one line of an added voice pack (`audio.voice_pack.preview`). Like any preview it
/// works while Audio Mode is off and changes nothing; it resolves that pack, not the active one.
pub fn voice_pack_preview(id: &str, key: &str) -> Result<Value> {
    let canonical = crate::audio_pack::KEYS
        .iter()
        .copied()
        .find(|k| *k == key)
        .ok_or_else(|| anyhow!("unknown audio key"))?;
    if !enqueue(canonical, true, Playback::VoicePack(id.to_string())) {
        return Err(anyhow!("audio is busy; try the preview again"));
    }
    Ok(json!({"queued": true, "id": id, "key": canonical}))
}

/// A cue Voice Mode plays (the heard signal, a permission answered by voice), under Audio Mode's
/// rules: only while Audio Mode is on, through the same lanes and the arbiter (AC-172).
pub fn cue(_d: &Arc<Daemon>, key: &str) {
    let Some(key) = KEYS.iter().copied().find(|k| *k == key) else { return };
    let _ = enqueue(key, false, Playback::Tone);
}

fn enqueue(key: &'static str, preview: bool, playback: Playback) -> bool {
    // Both lanes are bounded; attention cannot be displaced by routine bursts.
    RUNTIME
        .get()
        .is_some_and(|runtime| runtime.enqueue(key, preview, playback))
}

#[derive(Default)]
struct BurstGate {
    last_by_key: HashMap<&'static str, Instant>,
}

impl BurstGate {
    fn allow(&mut self, key: &'static str, now: Instant) -> bool {
        if self
            .last_by_key
            .get(key)
            .is_some_and(|last| now.duration_since(*last) < Duration::from_millis(800))
        {
            return false;
        }
        self.last_by_key.insert(key, now);
        true
    }
}

/// Start once after reconciliation. Subscribe only to future live events: a daemon
/// restart must not replay old cues.
pub fn start(d: Arc<Daemon>) -> Result<()> {
    let enabled = stored_enabled(&d)?;
    let mut events = d.events.subscribe();
    let (routine_tx, mut routine_rx) = mpsc::channel::<Cue>(4);
    let (urgent_tx, mut urgent_rx) = mpsc::channel::<Cue>(2);
    let _ = RUNTIME.set(Runtime {
        enabled: AtomicBool::new(enabled),
        routine: routine_tx,
        urgent: urgent_tx,
    });
    let d_player = d.clone();
    tokio::spawn(async move {
        loop {
            let cue = tokio::select! {
                biased;
                Some(cue) = urgent_rx.recv() => cue,
                Some(cue) = routine_rx.recv() => cue,
                else => break,
            };
            if !cue.preview
                && !RUNTIME
                    .get()
                    .is_some_and(|runtime| runtime.enabled.load(Ordering::Relaxed))
            {
                continue;
            }
            // One speaker at a time (AC-172): Voice Mode may hold a cue for the end of Overseer's
            // phrase or the owner's thought, or drop a routine one while the owner speaks.
            let cue_ms = cue.cue_ms();
            let d_cue = d_player.clone();
            match tokio::task::spawn_blocking(move || if cue.preview || crate::voice::before_cue(cue.key, cue_ms) { play(cue.key, &cue.playback, &d_cue) } else { Ok(()) }).await {
                Ok(Ok(())) => {}
                Ok(Err(e)) => crate::log(&format!("audio playback failed: {e}")),
                Err(e) => crate::log(&format!("audio worker ended: {e}")),
            }
        }
    });
    tokio::spawn(async move {
        let mut attention = HashSet::<String>::new();
        let mut burst = BurstGate::default();
        let mut needs = NeedCoalescer::default();
        // A terminal run can still be only one failed attempt in a logical task whose goal is
        // moving to a successor. Remember which run identities already have a delayed verdict so
        // duplicate status projections cannot schedule duplicate lines.
        let mut pending_failures = TerminalFailureGate::default();
        let replay = replay_hook();
        let (replay_tx, mut replay_rx) = mpsc::unbounded_channel::<Event>();
        loop {
            // Owner needs are held as one batch for the coalescing window (see `NeedCoalescer`).
            // Race the next event against that deadline so the live set is revalidated at playback:
            // several survivors produce the plural, one produces its individual line, zero silence.
            let event = tokio::select! {
                biased;
                recv = events.recv() => match recv {
                    Ok(event) => {
                        if let Some((kinds, delay)) = &replay {
                            if kinds.contains(&event.kind) {
                                let (again, tx, delay) = (event.clone(), replay_tx.clone(), *delay);
                                tokio::spawn(async move {
                                    tokio::time::sleep(delay).await;
                                    let _ = tx.send(again);
                                });
                            }
                        }
                        Some(event)
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(_) => break,
                },
                Some(event) = replay_rx.recv() => Some(event),
                () = sleep_until_opt(needs.deadline()) => None,
            };
            let Some(runtime) = RUNTIME.get() else { break };
            // The window closed: flush the revalidated batch (taking it so the timer cannot spin
            // on a past deadline) and play its plural or surviving individual if Audio Mode is on.
            let Some(event) = event else {
                let now = Instant::now();
                needs.retain_open(|identity| need_still_open(&d, identity));
                if let Some(key) = needs.flush(now) {
                    if runtime.enabled.load(Ordering::Relaxed) && burst.allow(key, now) {
                        let _ = enqueue(key, false, Playback::Pack);
                    }
                }
                continue;
            };
            if !runtime.enabled.load(Ordering::Relaxed) {
                continue;
            }
            // When a twelve-line pack is the voice (a voice pack, a From-folder pack, or System voice,
            // which is a speaking pack), the daemon classifies semantic state into the
            // canonical vocabulary and plays through the pack. Otherwise the loop plays the Overseer
            // tones.
            let system = selection(&d).is_ok_and(|s| s.track == Track::System);
            if system || crate::audio_pack::mod_source_selected(&d) || crate::audio_pack::active_folder_pack(&d).is_some() {
                twelve_line_event(&d, &event, &mut burst, &mut needs, &mut pending_failures);
                continue;
            }
            // Overseer needing the owner (a proposal that waits, a conflict that needs a decision)
            // is one attention cue under the same one-per-need gate (AC-199, AC-143).
            let needs_owner = (event.kind == "proposal" && event.payload["state"].as_str().unwrap_or("open") == "open")
                || (event.kind == "conflict" && event.payload["needs_decision"] == true && event.payload["changed"] != true);
            if needs_owner {
                if burst.allow("agent_needs_attention", Instant::now()) {
                    let _ = enqueue("agent_needs_attention", false, Playback::Tone);
                }
                continue;
            }
            let Some(run_id) = event.run_id.as_deref() else {
                continue;
            };
            // Overseer's own run and watchers make no sound (their wakes, check-ins and findings
            // of fine are the daemon's business, not the owner's).
            if matches!(d.run_role(run_id).as_str(), "overseer" | "watcher") {
                continue;
            }
            let is_root = d
                .store
                .lock()
                .unwrap()
                .run(run_id)
                .ok()
                .flatten()
                .is_some_and(|run| run.parent_run_id.is_none());
            if !is_root {
                continue;
            }
            let Some(key) = classify(&event, &mut attention) else {
                continue;
            };
            // Keep simultaneous attention quiet even when start or completion
            // events from other agents arrive between blocker events.
            if !burst.allow(key, Instant::now()) {
                continue;
            }
            let _ = enqueue(key, false, Playback::Tone);
        }
    });
    Ok(())
}

/// Test hook `OVERSEER_TEST_AUDIO_REPLAY=<kind>[,<kind>...]:<ms>`: the audio loop receives every
/// live event of those kinds a second time, `<ms>` later, exactly as it was recorded. A daemon
/// emits each transition once, so a duplicate arriving after the burst and coalescing windows can
/// only be proven this way (AC-284, AC-286). A release build ignores it.
fn replay_hook() -> Option<(Vec<String>, Duration)> {
    let raw = crate::test_hooks::var("OVERSEER_TEST_AUDIO_REPLAY").ok()?;
    let (kinds, ms) = raw.rsplit_once(':')?;
    let delay = Duration::from_millis(ms.parse().ok()?);
    Some((kinds.split(',').map(str::to_string).collect(), delay))
}

const MAX_OPEN_NEEDS: usize = 1024;

/// The coalescing window. An owner need is held this long before its individual line plays, so a
/// second distinct need arriving in the window can replace both with the plural line (AC-283). It
/// doubles as how long a need stays counted for the distinct-need total. Overridable for
/// deterministic tests through `OVERSEER_AUDIO_NEED_WINDOW_MS`.
fn need_window() -> Duration {
    static WINDOW: OnceLock<Duration> = OnceLock::new();
    *WINDOW.get_or_init(|| {
        std::env::var("OVERSEER_AUDIO_NEED_WINDOW_MS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .map(Duration::from_millis)
            .unwrap_or_else(|| Duration::from_millis(800))
    })
}

/// Sleep until an optional deadline; with no deadline, never wakes. Lets the consumer loop race the
/// next event against a held need's window closing.
async fn sleep_until_opt(deadline: Option<Instant>) {
    match deadline {
        Some(dl) => tokio::time::sleep_until(tokio::time::Instant::from_std(dl)).await,
        None => std::future::pending().await,
    }
}

/// Cross-unit coalescing of owner-actionable needs, keyed by logical need identity, within the
/// window. AC-283 requires the plural line to *replace* the individual lines and to revalidate at
/// playback. The whole batch is therefore held until its deadline: several still-open identities
/// produce the plural (`agents_need_attention`) or Swarm line, one produces its own line, and zero
/// stay silent. Resolving a need before that deadline removes it from the live set.
#[derive(Default)]
struct NeedCoalescer {
    open: HashMap<String, OpenNeed>,
    announced: HashSet<String>,
    deadline: Option<Instant>,
}

struct OpenNeed {
    key: &'static str,
}

impl NeedCoalescer {
    /// Observe an owner need by its logical identity. A batch whose deadline already elapsed is
    /// flushed before this new need begins the next window; otherwise every need remains held so a
    /// resolution before playback can honestly reduce plural to one or zero.
    fn observe(
        &mut self,
        identity: &str,
        key: &'static str,
        now: Instant,
    ) -> Option<&'static str> {
        let window = need_window();
        let due = if self.deadline.is_some_and(|deadline| now >= deadline) {
            self.flush(now)
        } else {
            None
        };
        if self.announced.contains(identity) {
            return due;
        }
        if self.deadline.is_none() {
            self.deadline = Some(now + window);
        }
        if self.open.len() >= MAX_OPEN_NEEDS {
            if let Some(identity) = self.open.keys().next().cloned() {
                self.open.remove(&identity);
            }
        }
        self.open.insert(identity.to_string(), OpenNeed { key });
        due
    }

    /// Forget a need once it resolves, so a later identical identity is a genuinely new need, and
    /// leave the rest of the batch to be classified honestly at playback.
    fn resolve(&mut self, identity: &str) {
        self.open.remove(identity);
        self.announced.remove(identity);
        if self.open.is_empty() {
            self.deadline = None;
        }
    }

    /// At the batch deadline, choose the cue from the live set and clear it atomically.
    fn flush(&mut self, now: Instant) -> Option<&'static str> {
        if !self.deadline.is_some_and(|deadline| now >= deadline) {
            return None;
        }
        self.deadline = None;
        let open = std::mem::take(&mut self.open);
        if self.announced.len() + open.len() > MAX_OPEN_NEEDS {
            let drop = self.announced.len() + open.len() - MAX_OPEN_NEEDS;
            let evicted = self.announced.iter().take(drop).cloned().collect::<Vec<_>>();
            for identity in evicted {
                self.announced.remove(&identity);
            }
        }
        self.announced.extend(open.keys().cloned());
        // Each open identity is one distinct top-level unit: a Swarm's director and worker reports
        // already share one identity. Two or more units are the plural line, whether or not one of
        // them is a Swarm (AC-283, AC-286).
        if open.len() >= 2 {
            return crate::audio_classify::coalesce_needs(open.len(), false);
        }
        open.into_values().next().map(|need| need.key)
    }

    /// Revalidate held needs at playback: drop every open need the durable state no longer has.
    fn retain_open(&mut self, still_open: impl Fn(&str) -> bool) {
        self.open.retain(|identity, _| still_open(identity));
        if self.open.is_empty() {
            self.deadline = None;
        }
    }

    /// Forget announced needs the durable state has since cleared, so the next one is new. Used for
    /// needs whose resolution has no event of its own (a Swarm need shared by several members).
    fn forget_closed(&mut self, still_open: impl Fn(&str) -> bool) {
        self.announced.retain(|identity| still_open(identity));
    }

    /// Whether any announced need matches, so callers can skip the durable check when none does.
    fn has_announced(&self, prefix: &str) -> bool {
        self.announced.iter().any(|identity| identity.starts_with(prefix))
    }

    /// The deadline of the current need batch, if any, for the consumer loop's window timer.
    fn deadline(&self) -> Option<Instant> {
        self.deadline
    }
}

/// Derive the semantic signal for one live event (the reachable producer paths), classify it, and
/// play the resulting canonical key through the active From-folder pack. Keeps the standard's
/// invariants: constituent and Overseer-ordinary work is silent; recovery that can still resolve is
/// silent; several distinct needy top-level units coalesce into the plural line that replaces their
/// individual lines; a terminal outcome is never turned into the plural attention line; duplicate
/// transitions within the window are dropped.
fn twelve_line_event(
    d: &Arc<Daemon>,
    event: &Event,
    burst: &mut BurstGate,
    needs: &mut NeedCoalescer,
    pending_failures: &mut TerminalFailureGate,
) {
    if needs.has_announced(SWARM_NEED) {
        needs.forget_closed(|identity| need_still_open(d, identity));
    }
    let Some(signal) = derive_signal(d, event) else {
        return;
    };
    // A resolved need clears its identity so a genuinely new need may announce later.
    if let Some(identity) = &signal.resolved {
        needs.resolve(identity);
    }
    if signal.resolve_only {
        return;
    }
    let decision = crate::audio_triggers::derive(&signal.signal);
    let Some(key) = decision.key else {
        return;
    };
    if key == "swarm_complete" {
        let Some(id) = event.payload["swarm_run_id"].as_str() else { return };
        if pending_failures.schedule(&format!("swarm-complete:{id}")) {
            let _ = enqueue(key, false, Playback::SwarmCompletion(id.to_string()));
        }
        return;
    }
    // Owner-actionable needs are held as a batch for the window. At playback the live set chooses
    // plural, one surviving individual, or silence. `observe` returns only an earlier batch that
    // was already due before this event began a new window.
    if decision.is_owner_need {
        if let Some(identity) = &decision.need_identity {
            let now = Instant::now();
            if let Some(due) = needs.observe(identity, key, now) {
                if burst.allow(due, now) {
                    let _ = enqueue(due, false, Playback::Pack);
                }
            }
            return;
        }
    }
    // `failed` is a run-local fact, while the spoken line is about the logical task. Hold the
    // verdict briefly: goal recovery may supersede this failed attempt with another account/model.
    // The delayed check reads durable state, so a handoff or recovery decision that wins before
    // playback cancels the stale line. A daemon restart drops this in-memory timer and never
    // replays the historical status event.
    if key == "agent_failed" {
        let Some(run_id) = signal.terminal_run else { return };
        if !pending_failures.schedule(&format!("{key}:{run_id}")) {
            return;
        }
        let daemon = d.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(800)).await;
            // Usage recovery can legitimately take longer than the audio coalescing window. Wait
            // for its durable routing verdict instead of guessing from elapsed time. A restart
            // drops this task; historical events are never replayed.
            for _ in 0..600 {
                match terminal_failure_verdict(&daemon, &run_id) {
                    TerminalFailureVerdict::Play => {
                        if crate::audio_pack::active_folder_pack(&daemon).is_some() {
                            let _ = enqueue("agent_failed", false, Playback::Pack);
                        }
                        break;
                    }
                    TerminalFailureVerdict::Cancel => break,
                    TerminalFailureVerdict::Wait => {
                        tokio::time::sleep(Duration::from_millis(100)).await;
                    }
                }
            }
        });
        return;
    }
    // A disconnected run is likewise only an unexpected stop after bounded recovery has failed.
    // Hold the cue long enough for a live reattach, status repair or committed successor to win.
    // A restart drops the timer and reconciliation finishes before the new audio subscription.
    if key == "agent_stopped_unexpectedly" {
        let Some(run_id) = signal.terminal_run else { return };
        if !pending_failures.schedule(&format!("{key}:{run_id}")) {
            return;
        }
        let daemon = d.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(800)).await;
            if unexpected_stop_is_fresh(&daemon, &run_id)
                && crate::audio_pack::active_folder_pack(&daemon).is_some()
            {
                let _ = enqueue("agent_stopped_unexpectedly", false, Playback::Pack);
            }
        });
        return;
    }
    // A Swarm is initiated once its first director's program is actually running and the Swarm is
    // still live; a replayed first turn, a director that never spawned, or a Swarm stopped before
    // playback stays silent (AC-284).
    if key == "swarm_initiated" {
        let Some(run_id) = event.run_id.clone() else { return };
        let Some(swarm) = swarm_of_member(&d.store.lock().unwrap().conn, &run_id) else { return };
        if !pending_failures.schedule(&format!("{key}:{swarm}")) {
            return;
        }
        let daemon = d.clone();
        tokio::spawn(async move {
            for _ in 0..600 {
                match start_verdict(&daemon, &run_id) {
                    TerminalFailureVerdict::Play => {
                        let live = swarm_live(&daemon.store.lock().unwrap().conn, &swarm);
                        if live && crate::audio_pack::active_folder_pack(&daemon).is_some() {
                            let _ = enqueue("swarm_initiated", false, Playback::SwarmInitiation(swarm));
                        }
                        break;
                    }
                    TerminalFailureVerdict::Cancel => break,
                    TerminalFailureVerdict::Wait => tokio::time::sleep(Duration::from_millis(50)).await,
                }
            }
        });
        return;
    }
    // A start is one transition per run: a replayed first-turn event never announces again.
    if key == "agent_started" {
        let Some(run_id) = event.run_id.as_deref() else { return };
        if !pending_failures.schedule(&format!("{key}:{run_id}")) {
            return;
        }
    }
    // Starts, completions and terminal outcomes announce immediately; coalesce identical transitions
    // within the window (duplicate events, interleaved starts/completions from other units).
    if !burst.allow(key, Instant::now()) {
        return;
    }
    // The first turn is recorded before the program is spawned. Announce the start only once the
    // supervisor reports the program running; a program that could not start is silent (AC-275).
    if key == "agent_started" {
        let Some(run_id) = event.run_id.clone() else { return };
        let daemon = d.clone();
        tokio::spawn(async move {
            for _ in 0..600 {
                match start_verdict(&daemon, &run_id) {
                    TerminalFailureVerdict::Play => {
                        if crate::audio_pack::active_folder_pack(&daemon).is_some() {
                            let _ = enqueue("agent_started", false, Playback::Pack);
                        }
                        break;
                    }
                    TerminalFailureVerdict::Cancel => break,
                    TerminalFailureVerdict::Wait => tokio::time::sleep(Duration::from_millis(50)).await,
                }
            }
        });
        return;
    }
    let _ = enqueue(key, false, Playback::Pack);
}

/// Whether a run's program actually began: the supervisor records `shim.json` once the program
/// is spawned, and `exit.json` with a spawn error when it could not be.
fn start_verdict(d: &Arc<Daemon>, run_id: &str) -> TerminalFailureVerdict {
    let process = d.store.lock().unwrap().run_process(run_id);
    let Ok(Some((dir, _, _))) = process else { return TerminalFailureVerdict::Wait };
    let dir = std::path::Path::new(&dir);
    if dir.join("shim.json").exists() {
        return TerminalFailureVerdict::Play;
    }
    let spawn_failed = std::fs::read(dir.join("exit.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .is_some_and(|exit| !exit["spawn_error"].is_null());
    if spawn_failed {
        return TerminalFailureVerdict::Cancel;
    }
    let ended = d.store.lock().unwrap().run(run_id).ok().flatten()
        .is_some_and(|run| !crate::daemon::ACTIVE.contains(&run.status.as_str()));
    if ended { TerminalFailureVerdict::Cancel } else { TerminalFailureVerdict::Wait }
}

/// One delayed verdict per failed run identity. The durable freshness check decides whether that
/// verdict still represents the logical task; this gate only prevents replayed/duplicate live
/// projections from creating two timers for the same attempt.
#[derive(Default)]
struct TerminalFailureGate {
    pending: HashSet<String>,
}

const MAX_PENDING_FAILURES: usize = 1024;

impl TerminalFailureGate {
    fn schedule(&mut self, run_id: &str) -> bool {
        if self.pending.contains(run_id) {
            return false;
        }
        // This is replay protection, not permanent history. Keep long-lived daemons bounded; a
        // historical event is never re-fed after eviction, while a genuinely new live attempt has
        // its own run id.
        if self.pending.len() >= MAX_PENDING_FAILURES {
            if let Some(evicted) = self.pending.iter().next().cloned() {
                self.pending.remove(&evicted);
            }
        }
        self.pending.insert(run_id.to_string())
    }
}

/// A derived signal plus, when this event resolves a need, the logical identity it cleared.
struct DerivedSignal {
    signal: crate::audio_triggers::Signal,
    resolved: Option<String>,
    terminal_run: Option<String>,
    /// An active or paused status: it only resolves an open need and never announces.
    resolve_only: bool,
}

/// Whether a delayed failed-run verdict still represents the end of its logical task. Goal
/// recovery is authoritative: a pending/recovering goal or a committed successor makes this run
/// an intermediate attempt, even though the run itself remains failed for auditability.
enum TerminalFailureVerdict {
    Play,
    Wait,
    Cancel,
}

fn terminal_failure_verdict(d: &Arc<Daemon>, run_id: &str) -> TerminalFailureVerdict {
    if d.hold_of(run_id).is_some() {
        return TerminalFailureVerdict::Cancel;
    }
    let store = d.store.lock().unwrap();
    let Ok(Some(run)) = store.run(run_id) else { return TerminalFailureVerdict::Cancel };
    if run.status != "failed" {
        return TerminalFailureVerdict::Cancel;
    }
    let handed_off = store.conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM continuity_handoffs WHERE predecessor=?1)",
        [run_id],
        |row| row.get::<_, bool>(0),
    ).unwrap_or(false);
    if handed_off {
        return TerminalFailureVerdict::Cancel;
    }
    let goal: Option<String> = store.conn.query_row(
        "SELECT content FROM agent_goals WHERE run_id=?1",
        [run_id],
        |row| row.get(0),
    ).optional().ok().flatten();
    let Some(goal) = goal.as_deref().and_then(|raw| serde_json::from_str::<Value>(raw).ok()) else {
        return TerminalFailureVerdict::Play;
    };
    if matches!(goal["state"].as_str(), Some("cleared" | "done")) {
        return TerminalFailureVerdict::Cancel;
    }
    if goal["recovery_class"].as_str() == Some("usage_limit") {
        return if goal["recovery_exhausted"] == true {
            TerminalFailureVerdict::Play
        } else {
            TerminalFailureVerdict::Wait
        };
    }
    if matches!(goal["phase"].as_str(), Some("recovery_pending" | "recovering")) {
        TerminalFailureVerdict::Wait
    } else {
        TerminalFailureVerdict::Play
    }
}

/// Revalidate an apparent execution loss at playback time. A run that has reattached, resolved or
/// moved to a successor is no longer an unexpected stop. Externally killed harness processes keep
/// AC-06's `failed` lifecycle status, so their exact structured failure class is the authority.
fn unexpected_stop_is_fresh(d: &Arc<Daemon>, run_id: &str) -> bool {
    if d.hold_of(run_id).is_some() {
        return false;
    }
    let store = d.store.lock().unwrap();
    let Ok(Some(run)) = store.run(run_id) else { return false };
    let handed_off = store.conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM continuity_handoffs WHERE predecessor=?1)",
        [run_id],
        |row| row.get::<_, bool>(0),
    ).unwrap_or(false);
    if handed_off {
        return false;
    }
    if run.status == "disconnected" {
        return true;
    }
    if run.status != "failed" {
        return false;
    }
    store.conn.query_row(
        "SELECT json_extract(payload,'$.failure_class') FROM events
         WHERE run_id=?1 AND kind='status' ORDER BY seq DESC LIMIT 1",
        [run_id],
        |row| row.get::<_, Option<String>>(0),
    ).optional().ok().flatten().flatten().as_deref() == Some("unexpected_process_loss")
}

/// Map one live daemon event to a twelve-line [`crate::audio_triggers::Signal`] for the reachable
/// producer paths: a root agent's first turn, successful completion, owner-need and terminal status,
/// and Overseer's own proposal/conflict needs. Deeper per-producer dispositions (distinguishing
/// permission from reply from sign-in on every harness, Swarm objective readiness/completion events)
/// remain the inventory's open producer work; this covers the paths whose state the daemon already
/// records and routes the rest to silence rather than guessing.
fn derive_signal(d: &Arc<Daemon>, event: &Event) -> Option<DerivedSignal> {
    use crate::audio_triggers::{role_from_run_role, Recovery, Role, Signal, State};

    // The whole Swarm stalled on the owner after its director exhausted recovery, or that stall
    // cleared (AC-286). The edge is durable and recorded once by `swarm::attention`.
    if event.kind == "swarm_attention" {
        let swarm = event.payload["swarm_run_id"].as_str()?;
        let identity = format!("{SWARM_NEED}{swarm}");
        if event.payload["state"] == "open" {
            return Some(DerivedSignal {
                signal: Signal { role: Role::SwarmDirector, is_root: true,
                    state: State::SwarmNeedsAttention, recovery: Recovery::Exhausted,
                    identity: Some(identity) },
                resolved: None, terminal_run: None, resolve_only: false,
            });
        }
        return Some(DerivedSignal {
            signal: Signal { role: Role::SwarmDirector, is_root: true, state: State::Started,
                recovery: Recovery::Recovering, identity: None },
            resolved: (!swarm_need_open(d, swarm)).then_some(identity),
            terminal_run: None, resolve_only: true,
        });
    }

    if event.kind == "swarm_completed" {
        let id = event.payload["swarm_run_id"].as_str()?;
        let store = d.store.lock().unwrap();
        let valid: bool = store.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM swarm_completions c JOIN swarm_runs r ON r.id=c.run_id
             WHERE c.run_id=?1 AND r.status='completed' AND NOT EXISTS
             (SELECT 1 FROM swarm_completion_invalidations i WHERE i.run_id=c.run_id))",
            [id], |r| r.get(0)).ok()?;
        if !valid { return None; }
        return Some(DerivedSignal {
            signal: Signal { role: Role::SwarmDirector, is_root: true,
                state: State::SwarmComplete, recovery: Recovery::Exhausted,
                identity: Some(format!("swarm-complete:{id}")) },
            resolved: None, terminal_run: None, resolve_only: false,
        });
    }

    // A daemon-verified, owner-provided dependency is an actionable blocker even though the
    // agent itself is stopped rather than sitting in a native `waiting_for_user` request. The
    // durable Needs card is the authority: ordinary goal prose, repairable failures and model
    // claims never enter this path. Key it to the frozen goal part so duplicate live projections
    // collapse to one cue.
    if event.kind == "overseer_message" {
        let card = &event.payload["message"]["card"];
        if card["kind"] == "needs"
            && card["need"] == "dependency"
            && card["state"] == "asked"
            && card["goal_target"] == "agent"
        {
            let run_id = card["goal_run_id"].as_str()?;
            let revision = card["goal_revision"].as_i64()?;
            let part_id = card["part_id"].as_str()?;
            let role = role_from_run_role(&d.run_role(run_id));
            let is_root = d
                .store
                .lock()
                .unwrap()
                .run(run_id)
                .ok()
                .flatten()
                .is_some_and(|run| run.parent_run_id.is_none());
            return Some(DerivedSignal {
                signal: Signal {
                    role,
                    is_root,
                    state: State::Blocked,
                    recovery: Recovery::Exhausted,
                    identity: Some(format!("goal-dependency:{run_id}:{revision}:{part_id}")),
                },
                resolved: None,
                terminal_run: None,
                resolve_only: false,
            });
        }
    }

    // An agent's goal that holds (its check passed, or the owner said it holds) is the logical
    // task's completion when its run has already ended its work: the run's own `completed` was
    // held back while the goal still continued or waited on its check (AC-276).
    if event.kind == "goal_state" && event.payload["state"] == "done" {
        if let Some(run_id) = event.run_id.as_deref() {
            let run = d.store.lock().unwrap().run(run_id).ok().flatten();
            if let Some(run) = run.filter(|run| run.status == "completed") {
                return Some(DerivedSignal {
                    signal: Signal {
                        role: role_from_run_role(&d.run_role(run_id)),
                        is_root: run.parent_run_id.is_none(),
                        state: State::Completed,
                        recovery: Recovery::Exhausted,
                        identity: None,
                    },
                    resolved: Some(format!("{run_id}:need")),
                    terminal_run: None,
                    resolve_only: false,
                });
            }
            return None;
        }
    }

    // Resuming or clearing the exact frozen part cancels a held blocker before playback. These
    // are live events only; `start` never replays history after a daemon restart.
    if matches!(event.kind.as_str(), "goal_state" | "goal_cleared") {
        let run_id = event.run_id.as_deref()?;
        let revision = event.payload["revision"].as_i64()?;
        let parts = event.payload["parts"].as_array()?;
        let part = if event.kind == "goal_cleared" {
            parts.iter().find(|part| {
                !part["dependency_id"].is_null() && part["state"] == "blocked"
            })?
        } else {
            parts
                .iter()
                .filter(|part| !part["dependency_id"].is_null())
                .max_by_key(|part| part["resumed_ms"].as_i64().unwrap_or_default())
                .filter(|part| !part["resumed_ms"].is_null())?
        };
        let part_id = part["id"].as_str()?;
        return Some(DerivedSignal {
            signal: Signal {
                role: role_from_run_role(&d.run_role(run_id)),
                is_root: true,
                state: State::Started,
                recovery: Recovery::Recovering,
                identity: None,
            },
            resolved: Some(format!("goal-dependency:{run_id}:{revision}:{part_id}")),
            terminal_run: None,
            resolve_only: false,
        });
    }

    // Overseer's own actionable owner need: a proposal that waits or a conflict needing a decision.
    // A proposal that merely surfaces an agent's own need (`cause`/`via` "needs") is that agent's
    // attention, not a second distinct one — the agent's own waiting status already announces it, so
    // it must not double-count toward the plural (AC-283) or speak twice.
    let proposal_surfaces_agent_need = event.payload["via"].as_str() == Some("needs")
        || event.payload["cause"].as_str() == Some("needs");
    let overseer_need = (event.kind == "proposal"
        && event.payload["state"].as_str().unwrap_or("open") == "open"
        && !proposal_surfaces_agent_need)
        || (event.kind == "conflict"
            && event.payload["needs_decision"] == true
            && event.payload["changed"] != true);
    if overseer_need {
        let identity = event
            .payload["id"]
            .as_str()
            .map(|id| format!("overseer:{id}"))
            .unwrap_or_else(|| format!("overseer:{}", event.kind));
        return Some(DerivedSignal {
            signal: Signal {
                role: Role::Overseer,
                is_root: true,
                state: State::Reply,
                recovery: Recovery::Exhausted,
                identity: Some(identity),
            },
            resolved: None,
            terminal_run: None,
            resolve_only: false,
        });
    }

    let run_id = event.run_id.as_deref()?;
    let role = role_from_run_role(&d.run_role(run_id));
    let is_root = d
        .store
        .lock()
        .unwrap()
        .run(run_id)
        .ok()
        .flatten()
        .is_some_and(|run| run.parent_run_id.is_none());

    // The first work turn of a unit. A successor run that continues the same task (a retry,
    // handoff or account recovery) is not a new start (AC-275).
    if event.kind == "turn_started" && event.payload["turn"]["n"] == 1 {
        if continues_earlier_run(d, run_id) {
            return None;
        }
        // A Swarm starts once, with its first director. A replacement director after a lost one is
        // the daemon's recovery, not a second Swarm (AC-284).
        if role == Role::SwarmDirector && !first_director(d, run_id) {
            return None;
        }
        let state = if role == Role::SwarmDirector {
            State::SwarmInitiated
        } else {
            State::Started
        };
        return Some(DerivedSignal {
            signal: Signal { role, is_root, state, recovery: Recovery::Exhausted, identity: None },
            resolved: None,
            terminal_run: None,
            resolve_only: false,
        });
    }
    if event.kind != "status" {
        return None;
    }
    let status = event.payload["status"].as_str()?;
    // A Swarm's director and workers never speak for themselves: an owner need any of them raises
    // is the one Swarm need (AC-286), and everything else they report is silent.
    if matches!(role, Role::SwarmDirector | Role::SwarmWorker) {
        return swarm_member_signal(d, run_id, role, event, status);
    }
    let need_identity = format!("{run_id}:need");
    let (state, recovery, resolved) = match status {
        // A live owner-actionable need. The daemon does not yet stamp every status with whether it
        // is a permission, reply or sign-in need, so a bare waiting status is classified as the
        // generic reply need; a status that carries an explicit `need` is honoured.
        "waiting_for_user" => {
            let state = match event.payload["need"].as_str() {
                Some("permission") => State::Permission,
                Some("sign_in") => State::SignIn,
                Some("blocked") => State::Blocked,
                _ => State::Reply,
            };
            (state, Recovery::Exhausted, None)
        }
        // Terminal failure after recovery is exhausted; a status still carrying a recovery marker
        // stays silent.
        "failed" if event.payload["failure_class"].as_str() == Some("unexpected_process_loss") => {
            (State::StoppedUnexpectedly, recovery_of(event), Some(need_identity.clone()))
        }
        "failed" if event.payload["need"].as_str() == Some("sign_in") => {
            (State::SignIn, recovery_of(event), None)
        }
        "failed" if event.payload["need"].as_str() == Some("blocked") => {
            (State::Blocked, recovery_of(event), None)
        }
        "failed" => (State::Failed, recovery_of(event), Some(need_identity.clone())),
        // An unexpected loss: distinct from a clean failure.
        "disconnected" => (
            State::StoppedUnexpectedly,
            recovery_of(event),
            Some(need_identity.clone()),
        ),
        // A turn that ends while the agent's goal still continues or waits on its check is an
        // intermediate turn, not the task's completion: the goal holding announces it (AC-276).
        "completed" if !goal_continues(d, run_id) => (State::Completed, Recovery::Exhausted, Some(need_identity.clone())),
        // Active or paused states (and a turn the goal continues past) resolve any open need and
        // never announce.
        "running" | "starting" | "queued" | "interrupted" | "completed" => {
            return Some(DerivedSignal {
                signal: Signal { role, is_root, state: State::Started, recovery: Recovery::Recovering, identity: None },
                resolved: Some(need_identity),
                terminal_run: None,
                resolve_only: true,
            })
        }
        _ => return None,
    };
    let is_need = matches!(state, State::Permission | State::Reply | State::SignIn | State::Blocked);
    let terminal_run = matches!(state, State::Failed | State::StoppedUnexpectedly)
        .then(|| run_id.to_string());
    Some(DerivedSignal {
        signal: Signal {
            role,
            is_root,
            state,
            recovery,
            identity: is_need.then(|| need_identity.clone()),
        },
        resolved,
        terminal_run,
        resolve_only: false,
    })
}

/// The identity prefix of a whole-Swarm need: one per Swarm, shared by its director and workers.
const SWARM_NEED: &str = "swarm-need:";

/// Whether a held or announced need is still live in the daemon's durable state, checked when the
/// coalescing window closes. An agent's own need (`<run>:need`) is live while that run still waits
/// on the owner, or ended blocked on a sign-in or capacity need; an answer, Stop or withdrawal that
/// came first makes it stale even when no status event announced the change. Other needs resolve
/// through their own events.
fn need_still_open(d: &Arc<Daemon>, identity: &str) -> bool {
    if let Some(swarm) = identity.strip_prefix(SWARM_NEED) {
        return swarm_need_open(d, swarm);
    }
    if let Some(run_id) = identity.strip_suffix(":need") {
        let store = d.store.lock().unwrap();
        let Ok(Some(run)) = store.run(run_id) else { return false };
        return match run.status.as_str() {
            "waiting_for_user" => true,
            "failed" => matches!(latest_need(&store.conn, run_id).as_deref(), Some("sign_in" | "blocked")),
            _ => false,
        };
    }
    true
}

/// Whether a director run is its Swarm's first director (generation 1).
fn first_director(d: &Arc<Daemon>, run_id: &str) -> bool {
    d.store.lock().unwrap().conn.query_row(
        "SELECT generation FROM swarm_director_owners WHERE overseer_run_id=?1",
        [run_id],
        |r| r.get::<_, i64>(0),
    ).is_ok_and(|generation| generation == 1)
}

/// Whether a Swarm is still a live run (not stopping, stopped, completed or invalidated).
fn swarm_live(conn: &rusqlite::Connection, swarm: &str) -> bool {
    conn.query_row(
        "SELECT status FROM swarm_runs WHERE id=?1",
        [swarm],
        |r| r.get::<_, String>(0),
    ).is_ok_and(|status| matches!(status.as_str(), "planning" | "running" | "paused"))
}

/// The Swarm a director or worker run belongs to.
fn swarm_of_member(conn: &rusqlite::Connection, run_id: &str) -> Option<String> {
    conn.query_row(
        "SELECT run_id FROM swarm_director_owners WHERE overseer_run_id=?1
         UNION ALL SELECT run_id FROM swarm_worker_launches WHERE overseer_run_id=?1 LIMIT 1",
        [run_id],
        |r| r.get(0),
    )
    .optional()
    .ok()
    .flatten()
}

/// The need a member's latest status carries (`permission`, `reply`, `sign_in`, `blocked`).
fn latest_need(conn: &rusqlite::Connection, run_id: &str) -> Option<String> {
    conn.query_row(
        "SELECT json_extract(payload,'$.need') FROM events WHERE run_id=?1 AND kind='status'
         ORDER BY seq DESC LIMIT 1",
        [run_id],
        |r| r.get::<_, Option<String>>(0),
    )
    .optional()
    .ok()
    .flatten()
    .flatten()
}

/// Which member reports are a whole-Swarm owner need. The director stands for the whole Swarm: its
/// approval, question, sign-in or blocked capacity stops every job, and so does its run ending in
/// failure, because nothing in the daemon replaces a failed director (only the owner can stop or
/// restart the Swarm). Whether the Swarm is still live is checked when the window closes. A
/// worker's permission or question is an owner decision nobody else may take; its sign-in,
/// capacity or failure is recoverable individual trouble the director routes around, so it stays
/// silent.
fn member_needs_owner(director: bool, status: &str, need: Option<&str>) -> bool {
    match (director, status) {
        (true, "waiting_for_user" | "failed") => true,
        (false, "waiting_for_user") => !matches!(need, Some("sign_in" | "blocked")),
        _ => false,
    }
}

/// Whether a Swarm still needs the owner: stalled on them, or a current member still waiting.
fn swarm_need_open(d: &Arc<Daemon>, swarm: &str) -> bool {
    let store = d.store.lock().unwrap();
    let conn = &store.conn;
    if crate::swarm::attention::stalled_on_owner(conn, swarm) {
        return true;
    }
    let live = conn
        .query_row("SELECT status FROM swarm_runs WHERE id=?1", [swarm], |r| r.get::<_, String>(0))
        .optional()
        .ok()
        .flatten()
        .is_some_and(|status| matches!(status.as_str(), "planning" | "running" | "paused" | "draining" | "stalled"));
    if !live {
        return false;
    }
    let members: Vec<(String, bool)> = conn
        .prepare(
            "SELECT overseer_run_id, 1 FROM swarm_director_owners WHERE run_id=?1 AND overseer_run_id IS NOT NULL
             UNION ALL SELECT overseer_run_id, 0 FROM swarm_worker_launches WHERE run_id=?1 AND overseer_run_id IS NOT NULL",
        )
        .and_then(|mut q| {
            q.query_map([swarm], |r| Ok((r.get(0)?, r.get::<_, i64>(1)? == 1)))?
                .collect::<rusqlite::Result<_>>()
        })
        .unwrap_or_default();
    members.iter().any(|(member, director)| {
        let status = store.run(member).ok().flatten().map(|run| run.status).unwrap_or_default();
        let (need, class) = latest_need_and_class(conn, member);
        member_needs_owner(*director, &status, member_need(need.as_deref(), class.as_deref()))
    })
}

/// A Swarm member's need. A member whose turn failed on its account's usage limit has no
/// recovery of its own: Continuity never parks a Swarm member and the Swarm does not move its
/// director, so for the director that is the whole Swarm blocked on capacity (AC-286).
fn member_need<'a>(need: Option<&'a str>, failure_class: Option<&str>) -> Option<&'a str> {
    need.or((failure_class == Some("quota")).then_some("blocked"))
}

/// The need and failure class a member's latest status carries.
fn latest_need_and_class(conn: &rusqlite::Connection, run_id: &str) -> (Option<String>, Option<String>) {
    conn.query_row(
        "SELECT json_extract(payload,'$.need'), json_extract(payload,'$.failure_class') FROM events
         WHERE run_id=?1 AND kind='status' ORDER BY seq DESC LIMIT 1",
        [run_id],
        |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<String>>(1)?)),
    )
    .optional()
    .ok()
    .flatten()
    .unwrap_or_default()
}

/// One director or worker status, mapped to the whole-Swarm need or to silence (AC-286).
fn swarm_member_signal(
    d: &Arc<Daemon>,
    run_id: &str,
    role: crate::audio_triggers::Role,
    event: &Event,
    status: &str,
) -> Option<DerivedSignal> {
    use crate::audio_triggers::{Recovery, Role, Signal, State};
    let swarm = swarm_of_member(&d.store.lock().unwrap().conn, run_id)?;
    let identity = format!("{SWARM_NEED}{swarm}");
    let need = member_need(event.payload["need"].as_str(), event.payload["failure_class"].as_str());
    if member_needs_owner(role == Role::SwarmDirector, status, need) {
        return Some(DerivedSignal {
            signal: Signal { role: Role::SwarmDirector, is_root: true,
                state: State::SwarmNeedsAttention, recovery: recovery_of(event),
                identity: Some(identity) },
            resolved: None, terminal_run: None, resolve_only: false,
        });
    }
    // Anything else a member reports may have cleared the Swarm's last open need.
    Some(DerivedSignal {
        signal: Signal { role, is_root: false, state: State::Started,
            recovery: Recovery::Recovering, identity: None },
        resolved: (!swarm_need_open(d, &swarm)).then_some(identity),
        terminal_run: None, resolve_only: true,
    })
}

/// Whether the run has an agent goal that is still working or waiting on its check.
fn goal_continues(d: &Arc<Daemon>, run_id: &str) -> bool {
    let store = d.store.lock().unwrap();
    let goal: Option<String> = store.conn.query_row(
        "SELECT content FROM agent_goals WHERE run_id=?1",
        [run_id],
        |row| row.get(0),
    ).optional().ok().flatten();
    goal.as_deref()
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .is_some_and(|goal| !matches!(goal["state"].as_str(), Some("cleared" | "done")))
}

/// Whether this run continues work an earlier run of the same task already started.
fn continues_earlier_run(d: &Arc<Daemon>, run_id: &str) -> bool {
    let store = d.store.lock().unwrap();
    let Some(run) = store.run(run_id).ok().flatten() else { return false };
    store
        .conn
        .query_row(
            "SELECT COUNT(*) FROM runs WHERE task_id=?1 AND id<>?2 AND created_ms<=?3",
            rusqlite::params![run.task_id, run_id, run.created_ms],
            |r| r.get::<_, i64>(0),
        )
        .is_ok_and(|n| n > 0)
}

/// Whether a status event still carries an active recovery marker. The daemon parks recoverable
/// connection/memory trouble before a final status, so an explicit `recovering: true` (or a
/// `waiting_for_connection`/`waiting_for_memory` disposition) keeps the cue silent until recovery
/// is genuinely exhausted.
fn recovery_of(event: &Event) -> crate::audio_triggers::Recovery {
    let recovering = event.payload["recovering"] == true
        || matches!(
            event.payload["disposition"].as_str(),
            Some("waiting_for_connection") | Some("waiting_for_memory") | Some("recovering")
        );
    if recovering {
        crate::audio_triggers::Recovery::Recovering
    } else {
        crate::audio_triggers::Recovery::Exhausted
    }
}

const MAX_ATTENTION_HISTORY: usize = 1024;

fn remember_attention(attention: &mut HashSet<String>, run_id: &str) -> bool {
    if attention.contains(run_id) {
        return false;
    }
    if attention.len() >= MAX_ATTENTION_HISTORY {
        // Terminal failures can remain in the log indefinitely; keep only a fixed
        // number of recent dedupe identities in this long-lived process.
        if let Some(evicted) = attention.iter().next().cloned() {
            attention.remove(&evicted);
        }
    }
    attention.insert(run_id.to_owned())
}

fn classify(event: &Event, attention: &mut HashSet<String>) -> Option<&'static str> {
    let run_id = event.run_id.as_ref()?;
    if event.kind == "turn_started" && event.payload["turn"]["n"] == 1 {
        return Some("agent_started");
    }
    if event.kind != "status" {
        return None;
    }
    match event.payload["status"].as_str()? {
        "waiting_for_user" | "failed" | "disconnected" if remember_attention(attention, run_id) => {
            Some("agent_needs_attention")
        }
        "completed" => {
            attention.remove(run_id);
            Some("agent_complete")
        }
        "running" | "starting" | "queued" | "interrupted" => {
            attention.remove(run_id);
            None
        }
        _ => None,
    }
}

fn bytes(key: &str) -> &'static [u8] {
    match key {
        "agent_queued" => include_bytes!("../assets/reactor/agent_queued.mp3"),
        "agent_started" => include_bytes!("../assets/reactor/agent_started.mp3"),
        "agent_resumed" => include_bytes!("../assets/reactor/agent_resumed.mp3"),
        "agent_progress" => include_bytes!("../assets/reactor/agent_progress.mp3"),
        "agent_complete" => include_bytes!("../assets/reactor/agent_complete.mp3"),
        "agent_stopped" => include_bytes!("../assets/reactor/agent_stopped.mp3"),
        "agent_needs_attention" => include_bytes!("../assets/reactor/agent_needs_attention.mp3"),
        "agent_failed" => include_bytes!("../assets/reactor/agent_failed.mp3"),
        "agent_unblocked" => include_bytes!("../assets/reactor/agent_unblocked.mp3"),
        "review_ready" => include_bytes!("../assets/reactor/review_ready.mp3"),
        "delivery_ready" => include_bytes!("../assets/reactor/delivery_ready.mp3"),
        "verification_passed" => include_bytes!("../assets/reactor/verification_passed.mp3"),
        _ => unreachable!("validated cue key"),
    }
}

fn playback_is_current(playback: &Playback, conn: &rusqlite::Connection) -> bool {
    if let Playback::SwarmInitiation(id) = playback {
        return swarm_live(conn, id);
    }
    let Playback::SwarmCompletion(id) = playback else { return true };
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM swarm_completions c JOIN swarm_runs r ON r.id=c.run_id
         WHERE c.run_id=?1 AND r.status='completed' AND NOT EXISTS
         (SELECT 1 FROM swarm_completion_invalidations i WHERE i.run_id=c.run_id))",
        [id], |row| row.get(0)).unwrap_or(false)
}

fn play(key: &str, playback: &Playback, d: &Arc<Daemon>) -> Result<()> {
    // Deterministic player-boundary fixture: reachable only with the existing capture sink,
    // bounded, and scoped to Swarm cues. It never substitutes a semantic event.
    if test_sink() {
        let gate = match key {
            "swarm_complete" => crate::test_hooks::var_os("OVERSEER_TEST_AUDIO_COMPLETION_GATE"),
            "swarm_initiated" => crate::test_hooks::var_os("OVERSEER_TEST_AUDIO_INITIATION_GATE"),
            _ => None,
        };
        if let Some(gate) = gate {
            let gate = PathBuf::from(gate);
            std::fs::write(gate.with_extension("waiting"), b"waiting")?;
            let deadline = Instant::now() + Duration::from_secs(15);
            while !gate.exists() {
                if Instant::now() >= deadline { return Err(anyhow!("Swarm playback fixture gate timed out")); }
                std::thread::sleep(Duration::from_millis(10));
            }
            std::fs::write(gate.with_extension("released"), b"released")?;
        }
    }
    // Runs after the Voice arbiter has released the queued cue, including in the test sink.
    if !playback_is_current(playback, &d.store.lock().unwrap().conn) { return Ok(()); }
    // The source label the test sink records, so a fixture can tell an Overseer tone cue from a
    // twelve-line From-folder cue without a speaker.
    // A chosen voice pack that is unavailable plays nothing, and nothing plays in its place.
    if matches!(playback, Playback::Pack | Playback::SwarmInitiation(_) | Playback::SwarmCompletion(_))
        && crate::audio_pack::mod_source_selected(d)
        && crate::audio_pack::active_pack(d).is_none()
    {
        return Err(anyhow!("the selected voice pack is unavailable"));
    }
    // A voice pack is recorded with its id and the played clip's digest, so a fixture can
    // prove which pack's file each key resolved to (AC-327).
    let voice_label = |id: &str, pack: Option<crate::audio_pack::ValidatedPack>| {
        let digest = pack.and_then(|p| p.resolve(key).ok()).and_then(|f| std::fs::read(f).ok())
            .map(|b| { use sha2::Digest; format!("{:x}", sha2::Sha256::digest(&b))[..12].to_string() })
            .unwrap_or_else(|| "unavailable".into());
        format!("voice:{id}:{digest}")
    };
    // A twelve-line key the chosen pack does not cover plays the Overseer tone for it; the test sink records it as `tone:<pack>` so a fixture can tell it
    // from the pack's own clip.
    let pack = match playback {
        Playback::Tone => None,
        Playback::Pack | Playback::SwarmInitiation(_) | Playback::SwarmCompletion(_) => crate::audio_pack::active_pack(d).map(|(id, p)| (id.unwrap_or_else(|| "folder".into()), p)),
        Playback::VoicePack(id) => crate::voice_pack::pack(d, id).map(|p| (id.clone(), p)),
    };
    let tone = pack.as_ref().is_some_and(|(_, p)| !p.covers(key));
    // A speaking pack's words for this key (the system speech engine, no file); the test sink
    // records `speech:<pack>:<sha256 of the words, 12>` so a fixture can tell whose words played.
    let spoken = pack.as_ref().and_then(|(id, p)| p.words(key).map(|w| (id.clone(), w.to_string())));
    let source = match playback {
        // A tone cue (an `audio.preview`, a Voice Mode cue) is always the Overseer tone.
        Playback::Tone => Track::Reactor.name().to_string(),
        _ if tone => format!("tone:{}", pack.as_ref().map(|(id, _)| id.as_str()).unwrap_or_default()),
        _ if spoken.is_some() => {
            use sha2::Digest;
            let (id, words) = spoken.as_ref().unwrap();
            format!("speech:{id}:{}", &format!("{:x}", sha2::Sha256::digest(words.as_bytes()))[..12])
        }
        Playback::Pack | Playback::SwarmInitiation(_) | Playback::SwarmCompletion(_) => match crate::audio_pack::active_pack(d) {
            Some((Some(id), pack)) if test_sink() => voice_label(&id, Some(pack)),
            _ => "folder".to_string(),
        },
        Playback::VoicePack(id) => if test_sink() { voice_label(id, crate::voice_pack::pack(d, id)) } else { String::new() },
    };
    if let Some(path) = crate::test_hooks::var_os("OVERSEER_TEST_AUDIO_LOG") {
        use std::io::Write;
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)?;
        // One append write per cue: a reader never sees half a line.
        file.write_all(format!("{source}:{key}\n").as_bytes())?;
        return Ok(());
    }
    if tone {
        return play_reactor(overseer_tone(key));
    }
    if let Some((_, words)) = &spoken {
        return play_speech(words, &selection(d)?.voice);
    }
    match playback {
        Playback::Pack | Playback::SwarmInitiation(_) | Playback::SwarmCompletion(_) => {
            // Resolve against the currently selected pack at playback time: a source switch or
            // folder loss while the cue waited makes it unavailable, so nothing stale plays.
            let pack = crate::audio_pack::active_folder_pack(d)
                .ok_or_else(|| anyhow!("the selected From-folder pack is no longer available"))?;
            play_file(&pack.resolve(key)?)
        }
        Playback::VoicePack(id) => {
            let pack = crate::voice_pack::pack(d, id)
                .ok_or_else(|| anyhow!("the voice pack is unavailable"))?;
            play_file(&pack.resolve(key)?)
        }
        Playback::Tone => play_reactor(key),
    }
}

/// The Overseer tone for a twelve-line key a pack does not cover: the built-in tone of the same
/// meaning (a start, a completion, a failure, a stop, or a call for the owner).
fn overseer_tone(key: &str) -> &'static str {
    match key {
        "agent_started" | "swarm_initiated" => "agent_started",
        "agent_complete" | "swarm_complete" => "agent_complete",
        "agent_failed" => "agent_failed",
        "agent_stopped_unexpectedly" => "agent_stopped",
        _ => "agent_needs_attention",
    }
}

fn play_file(path: &Path) -> Result<()> {
    let status = std::process::Command::new("/usr/bin/afplay")
        .arg(path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()?;
    if !status.success() {
        return Err(anyhow!("afplay exited with {status}"));
    }
    Ok(())
}

/// Says a speaking voice pack's words for one line with macOS `say` (System voice's, or a folder
/// pack's that asks for the system speech engine), in the Mac voice the owner chose (empty for this
/// Mac's default). Speech is made on the Mac; no file is written.
fn play_speech(words: &str, voice: &str) -> Result<()> {
    if !system_available() {
        return Err(anyhow!("macOS system speech is unavailable"));
    }
    let mut command = std::process::Command::new("/usr/bin/say");
    if !voice.is_empty() {
        command.arg("-v").arg(voice);
    }
    // The loader refuses words that start with "-", so they are never read as an option.
    let status = command
        .arg(words)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()?;
    if !status.success() {
        return Err(anyhow!("system speech exited with {status}"));
    }
    Ok(())
}

fn play_reactor(key: &str) -> Result<()> {
    if !reactor_available() {
        return Ok(());
    }
    let dir = paths::data_dir().join("audio/reactor-v1");
    paths::ensure_private_dir(&dir)?;
    play_file(&cached_cue(&dir, key)?)
}

fn cached_cue(dir: &Path, key: &str) -> Result<PathBuf> {
    let path = dir.join(format!("{key}.mp3"));
    // Compare the content, not the length: a cue from an earlier pack can have
    // the same size as the bundled one.
    if std::fs::read(&path).ok().as_deref() != Some(bytes(key)) {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let tmp = dir.join(format!("{key}.tmp"));
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&tmp)?;
        file.write_all(bytes(key))?;
        std::fs::rename(tmp, &path)?;
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    #[test]
    fn queued_swarm_initiation_requires_a_live_swarm_at_playback() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE swarm_runs(id TEXT,status TEXT);
            INSERT INTO swarm_runs VALUES('one','planning'),('other','running');").unwrap();
        let queued = super::Playback::SwarmInitiation("one".to_string());
        assert!(super::playback_is_current(&queued, &conn));
        for status in ["stopping", "stopped", "completed"] {
            conn.execute("UPDATE swarm_runs SET status=?1 WHERE id='one'", [status]).unwrap();
            assert!(!super::playback_is_current(&queued, &conn), "{status}");
        }
        conn.execute("DELETE FROM swarm_runs WHERE id='one'", []).unwrap();
        assert!(!super::playback_is_current(&queued, &conn));
    }

    #[test]
    fn queued_swarm_completion_revalidates_durable_result_at_playback() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE swarm_runs(id TEXT,status TEXT);
            CREATE TABLE swarm_completions(run_id TEXT);
            CREATE TABLE swarm_completion_invalidations(run_id TEXT);
            INSERT INTO swarm_runs VALUES('sw-one','running');").unwrap();
        let queued = super::Playback::SwarmCompletion("sw-one".to_string());
        assert!(!super::playback_is_current(&queued, &conn), "unfinished work is silent");
        conn.execute_batch("INSERT INTO swarm_completions VALUES('sw-one');
            UPDATE swarm_runs SET status='completed';").unwrap();
        assert!(super::playback_is_current(&queued, &conn));
        conn.execute("INSERT INTO swarm_completion_invalidations VALUES('sw-one')", []).unwrap();
        assert!(!super::playback_is_current(&queued, &conn), "a result invalidated while queued is silent");
        conn.execute("DELETE FROM swarm_completion_invalidations", []).unwrap();
        conn.execute("UPDATE swarm_runs SET status='stopped'", []).unwrap();
        assert!(!super::playback_is_current(&queued, &conn), "cancelled work is silent");
        let absent = super::Playback::SwarmCompletion("unknown".to_string());
        assert!(!super::playback_is_current(&absent, &conn));
    }
    use super::*;

    /// An unknown or removed stored track falls back to the Overseer pack and never fails
    /// `audio.get`; choosing one through `audio.set` is still refused.
    #[test]
    fn an_old_or_unknown_stored_track_is_the_overseer_pack() {
        for old in ["commander", "", "folder", "Reactor", "a-track-from-an-old-build"] {
            assert!(Track::stored(old) == Track::Reactor, "{old:?}");
            assert!(Track::parse(old).is_err(), "{old:?}");
        }
        assert!(Track::stored("reactor") == Track::Reactor);
        assert!(Track::stored("system") == Track::System);
    }

    #[test]
    fn every_twelve_line_key_has_an_overseer_tone() {
        for key in crate::audio_pack::KEYS {
            let tone = overseer_tone(key);
            assert!(KEYS.contains(&tone), "{key} -> {tone}");
            assert!(!bytes(tone).is_empty());
        }
        assert_eq!(overseer_tone("swarm_complete"), "agent_complete");
        assert_eq!(overseer_tone("agent_reply_required"), "agent_needs_attention");
    }
    fn event(kind: &str, status: Value) -> Event {
        Event {
            seq: 1,
            ts: 0,
            task_id: None,
            run_id: Some("root".into()),
            kind: kind.into(),
            source: "test".into(),
            confidence: "exact".into(),
            payload: status,
        }
    }
    #[test]
    fn core_transitions_are_broad_and_attention_is_deduped() {
        let mut attention = HashSet::new();
        assert_eq!(
            classify(
                &event("turn_started", json!({"turn":{"n":1}})),
                &mut attention
            ),
            Some("agent_started")
        );
        assert_eq!(
            classify(
                &event("turn_started", json!({"turn":{"n":2}})),
                &mut attention
            ),
            None
        );
        assert_eq!(
            classify(
                &event("permission", json!({"kind":"permission"})),
                &mut attention
            ),
            None
        );
        assert_eq!(
            classify(
                &event("status", json!({"status":"waiting_for_user"})),
                &mut attention
            ),
            Some("agent_needs_attention")
        );
        assert_eq!(
            classify(
                &event("status", json!({"status":"waiting_for_user"})),
                &mut attention
            ),
            None
        );
        assert_eq!(
            classify(
                &event("status", json!({"status":"running"})),
                &mut attention
            ),
            None
        );
        assert_eq!(
            classify(
                &event("status", json!({"status":"waiting_for_user"})),
                &mut attention
            ),
            Some("agent_needs_attention")
        );
        assert_eq!(
            classify(
                &event("status", json!({"status":"completed"})),
                &mut attention
            ),
            Some("agent_complete")
        );
        assert_eq!(
            classify(&event("status", json!({"status":"failed"})), &mut attention),
            Some("agent_needs_attention")
        );
        assert_eq!(
            classify(&event("status", json!({"status":"failed"})), &mut attention),
            None
        );
        assert_eq!(
            classify(
                &event("status", json!({"status":"disconnected"})),
                &mut attention
            ),
            None
        );
    }
    #[test]
    fn attention_can_queue_when_routine_cues_fill_their_lane() {
        let (routine, _routine_rx) = mpsc::channel(4);
        let (urgent, _urgent_rx) = mpsc::channel(2);
        let runtime = Runtime {
            enabled: AtomicBool::new(true),
            routine,
            urgent,
        };
        for _ in 0..4 {
            assert!(runtime.enqueue("agent_started", false, Playback::Tone));
        }
        assert!(runtime.enqueue("agent_needs_attention", false, Playback::Tone));
    }
    #[test]
    fn simultaneous_attention_is_coalesced_even_when_starts_interleave() {
        let start = Instant::now();
        let mut gate = BurstGate::default();
        assert!(gate.allow("agent_needs_attention", start));
        assert!(gate.allow("agent_started", start + Duration::from_millis(100)));
        assert!(!gate.allow("agent_needs_attention", start + Duration::from_millis(200)));
        assert!(gate.allow("agent_needs_attention", start + Duration::from_millis(900)));
    }
    #[test]
    fn duplicate_swarm_initiation_is_coalesced_without_muting_other_lines() {
        let start = Instant::now();
        let mut gate = BurstGate::default();
        assert!(gate.allow("swarm_initiated", start));
        assert!(gate.allow("agent_complete", start + Duration::from_millis(100)));
        assert!(!gate.allow("swarm_initiated", start + Duration::from_millis(200)));
        assert!(gate.allow("swarm_initiated", start + Duration::from_millis(900)));
    }
    #[test]
    fn a_duplicate_dependency_need_is_held_once_and_resolution_cancels_playback() {
        let start = Instant::now();
        let mut needs = NeedCoalescer::default();
        assert_eq!(needs.observe("goal-dependency:r:1:sdk", "agent_cannot_continue", start), None);
        assert_eq!(needs.observe("goal-dependency:r:1:sdk", "agent_cannot_continue",
            start + Duration::from_millis(10)), None, "duplicate live projections do not add a cue");
        needs.resolve("goal-dependency:r:1:sdk");
        assert_eq!(needs.flush(start + need_window() + Duration::from_millis(1)), None,
            "a blocker resolved inside the coalescing window never plays");
    }
    #[test]
    fn a_plural_batch_revalidates_to_one_or_zero_before_playback() {
        let start = Instant::now();
        let deadline = start + need_window() + Duration::from_millis(1);
        let mut needs = NeedCoalescer::default();
        assert_eq!(needs.observe("permission:r1", "agent_permission_required", start), None);
        assert_eq!(needs.observe("reply:r2", "agent_reply_required",
            start + Duration::from_millis(10)), None, "plural waits for playback freshness");
        needs.resolve("permission:r1");
        assert_eq!(needs.flush(deadline), Some("agent_reply_required"),
            "two needs resolving down to one plays that surviving individual, not a plural");
        assert_eq!(needs.observe("reply:r2", "agent_reply_required",
            deadline + Duration::from_millis(10)), None,
            "a replayed still-active need cannot start a second playback batch");
        assert_eq!(needs.deadline(), None);

        let mut needs = NeedCoalescer::default();
        assert_eq!(needs.observe("sign-in:r3", "agent_sign_in_required", start), None);
        assert_eq!(needs.observe("blocked:r4", "agent_cannot_continue",
            start + Duration::from_millis(10)), None);
        needs.resolve("sign-in:r3");
        needs.resolve("blocked:r4");
        assert_eq!(needs.flush(deadline), None,
            "two needs resolving down to zero stay silent");
    }
    #[test]
    fn swarm_member_reports_split_into_owner_needs_and_recoverable_trouble() {
        // The director stands for the whole Swarm: every owner wait, and its run ending in failure
        // (sign-in, capacity or any other cause: nothing replaces a failed director), is a Swarm
        // need. A disconnect is still being reattached.
        for need in [Some("permission"), Some("reply"), Some("sign_in"), Some("blocked"), None] {
            assert!(member_needs_owner(true, "waiting_for_user", need), "{need:?}");
            assert!(member_needs_owner(true, "failed", need), "{need:?}");
        }
        assert!(!member_needs_owner(true, "disconnected", None));
        for status in ["running", "completed", "interrupted"] {
            assert!(!member_needs_owner(true, status, None), "{status}");
        }
        // A worker's permission or question waits on the owner; its sign-in, capacity or failure
        // is individual trouble the director routes around.
        assert!(member_needs_owner(false, "waiting_for_user", Some("permission")));
        assert!(member_needs_owner(false, "waiting_for_user", Some("reply")));
        assert!(!member_needs_owner(false, "waiting_for_user", Some("sign_in")));
        assert!(!member_needs_owner(false, "waiting_for_user", Some("blocked")));
        assert!(!member_needs_owner(false, "failed", Some("sign_in")));
        for status in ["running", "completed", "failed", "interrupted"] {
            assert!(!member_needs_owner(false, status, None), "{status}");
        }
    }
    #[test]
    fn a_swarm_need_revalidates_at_playback_and_counts_as_one_unit() {
        let start = Instant::now();
        let deadline = start + need_window() + Duration::from_millis(1);
        // Director and worker reports share the Swarm identity: one unit, its own line.
        let mut needs = NeedCoalescer::default();
        needs.observe("swarm-need:s1", "swarm_needs_attention", start);
        needs.observe("swarm-need:s1", "swarm_needs_attention", start + Duration::from_millis(5));
        assert_eq!(needs.flush(deadline), Some("swarm_needs_attention"));
        // A Swarm and a separate agent are two units: the plural line, never the Swarm line.
        let mut needs = NeedCoalescer::default();
        needs.observe("swarm-need:s1", "swarm_needs_attention", start);
        needs.observe("r2:need", "agent_permission_required", start + Duration::from_millis(5));
        assert_eq!(needs.flush(deadline), Some("agents_need_attention"));
        // Cleared before playback: the held need drops and nothing plays.
        let mut needs = NeedCoalescer::default();
        needs.observe("swarm-need:s1", "swarm_needs_attention", start);
        needs.retain_open(|identity| identity != "swarm-need:s1");
        assert_eq!(needs.deadline(), None);
        assert_eq!(needs.flush(deadline), None);
        // An announced Swarm need cleared without its own event is forgotten, so the next is new.
        let mut needs = NeedCoalescer::default();
        needs.observe("swarm-need:s1", "swarm_needs_attention", start);
        assert_eq!(needs.flush(deadline), Some("swarm_needs_attention"));
        assert!(needs.has_announced(SWARM_NEED));
        needs.observe("swarm-need:s1", "swarm_needs_attention", deadline);
        assert_eq!(needs.deadline(), None, "a still-open announced need is not new");
        needs.forget_closed(|_| false);
        assert!(!needs.has_announced(SWARM_NEED));
        needs.observe("swarm-need:s1", "swarm_needs_attention", deadline);
        assert!(needs.deadline().is_some(), "after clearing, the next need is a new one");
    }
    #[test]
    fn a_duplicate_terminal_failure_schedules_one_verdict() {
        let mut failures = TerminalFailureGate::default();
        assert!(failures.schedule("failed-run"));
        assert!(!failures.schedule("failed-run"), "replayed status cannot create another timer");
        assert!(failures.schedule("another-run"), "a distinct logical attempt keeps its own verdict");
        assert!(failures.schedule("agent_started:run-1"));
        assert!(!failures.schedule("agent_started:run-1"), "a replayed first turn cannot start twice");
        assert!(failures.schedule("unexpected-stop:lost-run"));
        assert!(!failures.schedule("unexpected-stop:lost-run"),
            "a replayed unexpected-loss projection cannot create another timer");
        for i in 0..1100 {
            failures.schedule(&format!("failed-{i}"));
        }
        assert!(failures.pending.len() <= MAX_PENDING_FAILURES);
    }
    #[test]
    fn attention_history_stays_bounded_during_long_daemon_uptime() {
        let mut attention = HashSet::new();
        for i in 0..1100 {
            let mut item = event("status", json!({"status":"failed"}));
            item.run_id = Some(format!("failed-{i}"));
            assert_eq!(
                classify(&item, &mut attention),
                Some("agent_needs_attention")
            );
        }
        assert!(attention.len() <= 1024);
    }
    #[test]
    fn pack_has_twelve_short_original_cues() {
        let manifest: Value = serde_json::from_str(MANIFEST).unwrap();
        assert_eq!(manifest.as_array().unwrap().len(), KEYS.len());
        for cue in manifest.as_array().unwrap() {
            let key = cue["key"].as_str().unwrap();
            assert!(KEYS.contains(&key));
            assert!(cue["duration"].as_f64().unwrap() < 0.5);
            assert!(bytes(key).len() < 4_000);
            assert!(cue["provenance"].as_str().unwrap().contains("original"));
        }
    }
    #[test]
    fn a_cached_cue_from_another_pack_is_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let bundled = bytes("agent_started");
        let stale = dir.path().join("agent_started.mp3");
        std::fs::write(&stale, vec![0u8; bundled.len()]).unwrap();
        let path = cached_cue(dir.path(), "agent_started").unwrap();
        assert_eq!(path, stale);
        assert_eq!(std::fs::read(&path).unwrap(), bundled);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }
    #[test]
    fn manifest_describes_the_bundled_bytes() {
        use sha2::{Digest, Sha256};
        let manifest: Value = serde_json::from_str(MANIFEST).unwrap();
        let cues = manifest.as_array().unwrap();
        let listed: Vec<&str> = cues.iter().map(|cue| cue["key"].as_str().unwrap()).collect();
        assert_eq!(listed, KEYS, "one entry per key, in the daemon's order");
        let mut total = 0;
        for cue in cues {
            let key = cue["key"].as_str().unwrap();
            let bundled = bytes(key);
            total += bundled.len();
            assert_eq!(cue["mp3"], format!("{key}.mp3"));
            assert_eq!(cue["mp3_bytes"], bundled.len(), "{key}");
            assert_eq!(
                cue["sha256"].as_str().unwrap(),
                format!("{:x}", Sha256::digest(bundled)),
                "{key}"
            );
            assert_eq!(
                cue["default_auto"],
                DEFAULT_KEYS.contains(&key),
                "{key}: only the three core cues play by themselves"
            );
            assert!(cue.get("wav").is_none(), "{key}: no WAV is part of the pack");
        }
        assert_eq!(total, 31_488, "the owner-approved pack");
    }
}
