//! The phone gateway (Gate N): a second, authenticated entrance to the daemon, off by default.
//! The Unix socket in `server.rs` and its owner-only boundary (AC-08) are unchanged.
//! Wire format: docs/rfcs/phone-remote-protocol.md.

pub mod base32;
pub mod classes;
pub mod devices;
pub mod local;
mod mdns;
pub mod net;
pub mod noise;
pub mod pairing;
pub mod power;
pub mod push;
pub mod remote;
mod tailnet;

use crate::daemon::Daemon;
use crate::paths;
use anyhow::{anyhow, bail, Context, Result};
use devices::Device;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot, watch};
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

pub const DEFAULT_PORT: u16 = 47810;
pub const PATH: &str = "/v1";
const UPGRADE_WAIT: Duration = Duration::from_secs(5);
const FIRST_FRAME_WAIT: Duration = Duration::from_secs(10);
/// A connection has this long, from the moment it is accepted, to upgrade to a WebSocket and send
/// its first handshake message, and then this long again to take the reply. Slower is refused.
const HANDSHAKE_WAIT: Duration = Duration::from_secs(10);
/// At most this many connections are between accept and an authenticated session at once
/// (pairing included); one more is closed before anything is read from it. Sessions do not count.
const MAX_HANDSHAKES: usize = 16;
/// A session that sent nothing for this long is ended.
const IDLE: Duration = Duration::from_secs(60);
const FAILURE_WINDOW: Duration = Duration::from_secs(60);
const MAX_FAILURES_PER_ADDR: u32 = 10;
/// Sessions get this long to receive the notice before they are closed.
const NOTICE_GRACE: Duration = Duration::from_millis(200);

pub fn now_ms() -> i64 {
    crate::shim::now_ms() as i64 + test_clock_offset_ms()
}

/// Test-only: a duration from the environment that can only be shorter than the real one.
pub fn test_shorter(name: &str, real: Duration) -> Duration {
    match crate::test_hooks::var(name).ok().and_then(|v| v.parse::<u64>().ok()) {
        Some(ms) => real.min(Duration::from_millis(ms)),
        None => real,
    }
}

/// Test-only: moves the gateway's clock forward, to show that a pairing does not expire with time.
fn test_clock_offset_ms() -> i64 {
    static OFFSET: OnceLock<i64> = OnceLock::new();
    *OFFSET.get_or_init(|| crate::test_hooks::var("OVERSEER_TEST_CLOCK_OFFSET_MS").ok().and_then(|v| v.parse::<i64>().ok()).filter(|v| *v > 0).unwrap_or(0))
}

/// Test-only: every peer is treated as coming from this address. It can only refuse more peers:
/// a peer must still pass the range check with the address given here.
fn test_peer() -> Option<IpAddr> {
    crate::test_hooks::var("OVERSEER_TEST_GATEWAY_PEER").ok().and_then(|v| v.parse().ok())
}

fn idle() -> Duration {
    test_shorter("OVERSEER_TEST_GATEWAY_IDLE_MS", IDLE)
}

fn handshake_wait() -> Duration {
    test_shorter("OVERSEER_TEST_GATEWAY_HANDSHAKE_MS", HANDSHAKE_WAIT)
}

/// Test-only: fewer handshakes at once. It can only be lower than the real limit.
fn max_handshakes() -> usize {
    crate::test_hooks::var("OVERSEER_TEST_GATEWAY_MAX_HANDSHAKES").ok().and_then(|v| v.parse::<usize>().ok()).filter(|n| *n > 0).map_or(MAX_HANDSHAKES, |n| n.min(MAX_HANDSHAKES))
}

pub struct Identity {
    pub private: Vec<u8>,
    pub public: Vec<u8>,
}

impl Identity {
    pub fn fingerprint(&self) -> String {
        noise::fingerprint(&self.public)
    }
}

pub struct Session {
    pub device_id: String,
    pub device_name: String,
    pub addr: String,
    pub since_ms: i64,
    pub tx: mpsc::Sender<Value>,
    pub close: watch::Sender<bool>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Route { Lan, Tailnet(Ipv4Addr) }

struct Listening {
    route: Route,
    port: u16,
    stop: watch::Sender<bool>,
    mdns: Option<std::process::Child>,
}

/// One request id being run right now; later callers with the same id wait for its reply.
pub struct Inflight {
    reply: Mutex<Option<Value>>,
    done: Condvar,
}

pub struct Gateway {
    rt: OnceLock<tokio::runtime::Handle>,
    identity: Mutex<Option<Arc<Identity>>>,
    listening: Mutex<Option<Listening>>,
    shutting_down: Mutex<bool>,
    network: Mutex<Option<tailnet::Network>>,
    network_worker: OnceLock<()>,
    network_wake: Arc<tokio::sync::Notify>,
    bind_failed: AtomicBool,
    pub sessions: Mutex<HashMap<u64, Session>>,
    next_session: AtomicU64,
    pub pairing: Mutex<Option<pairing::Pairing>>,
    pub inflight: Mutex<HashMap<(String, String), Arc<Inflight>>>,
    // A blocked address can request a host rule. Only a local Mac client can grant it.
    address_requests: Mutex<HashMap<IpAddr, (String, Instant)>>,
    failures: Mutex<HashMap<IpAddr, (u32, Instant)>>,
    pub power: power::Power,
    /// The agent each window on the Mac is focused on, by connection.
    pub focus: Mutex<HashMap<u64, String>>,
}

impl Gateway {
    pub fn new() -> Self {
        Self {
            rt: OnceLock::new(),
            identity: Mutex::new(None),
            listening: Mutex::new(None),
            shutting_down: Mutex::new(false),
            network: Mutex::new(None),
            network_worker: OnceLock::new(),
            network_wake: Arc::new(tokio::sync::Notify::new()),
            bind_failed: AtomicBool::new(false),
            sessions: Mutex::new(HashMap::new()),
            next_session: AtomicU64::new(1),
            pairing: Mutex::new(None),
            inflight: Mutex::new(HashMap::new()),
            address_requests: Mutex::new(HashMap::new()),
            failures: Mutex::new(HashMap::new()),
            power: power::Power::default(),
            focus: Mutex::new(HashMap::new()),
        }
    }

    pub fn port(&self) -> Option<u16> {
        self.listening.lock().unwrap().as_ref().map(|l| l.port)
    }

    fn handle(&self) -> Result<tokio::runtime::Handle> {
        self.rt.get().cloned().ok_or_else(|| anyhow!("the gateway has no runtime yet"))
    }

    /// The gateway's key pair, created the first time phone access is turned on.
    pub fn identity(&self) -> Result<Arc<Identity>> {
        let mut slot = self.identity.lock().unwrap();
        if let Some(id) = slot.as_ref() {
            return Ok(id.clone());
        }
        let dir = paths::data_dir().join("gateway");
        paths::ensure_private_dir(&dir)?;
        let file = dir.join("identity.key");
        let private = match std::fs::read_to_string(&file) {
            Ok(text) => noise::unhex(text.trim()).context("gateway/identity.key is damaged")?,
            Err(_) => {
                let kp = noise::generate_keypair()?;
                write_private(&file, &noise::hex(&kp.private))?;
                kp.private
            }
        };
        if private.len() != 32 {
            bail!("gateway/identity.key is damaged");
        }
        let public = public_of(&private);
        let id = Arc::new(Identity { private, public });
        *slot = Some(id.clone());
        Ok(id)
    }

    /// True when this address failed too many handshakes in the last minute.
    fn limited(&self, ip: IpAddr) -> bool {
        let mut map = self.failures.lock().unwrap();
        map.retain(|_, (_, since)| since.elapsed() < FAILURE_WINDOW);
        map.get(&ip).is_some_and(|(n, _)| *n >= MAX_FAILURES_PER_ADDR)
    }

    fn failed(&self, addr: SocketAddr, why: &str) {
        let mut map = self.failures.lock().unwrap();
        let entry = map.entry(addr.ip()).or_insert((0, Instant::now()));
        entry.0 += 1;
        crate::log(&format!("gateway: refused {addr}: {why} (failure {} of {MAX_FAILURES_PER_ADDR} this minute)", entry.0));
    }

    pub fn session_count(&self) -> usize {
        self.sessions.lock().unwrap().len()
    }
}

impl Default for Gateway {
    fn default() -> Self {
        Self::new()
    }
}

fn write_private(path: &std::path::Path, text: &str) -> Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = std::fs::OpenOptions::new().create_new(true).write(true).mode(0o600).open(path)?;
    f.write_all(text.as_bytes())?;
    Ok(())
}

pub fn public_of(private: &[u8]) -> Vec<u8> {
    use snow::resolvers::{CryptoResolver, DefaultResolver};
    let mut dh = DefaultResolver.resolve_dh(&snow::params::DHChoice::Curve25519).expect("curve25519");
    dh.set(private);
    dh.pubkey().to_vec()
}

// ------------------------------------------------------------------ settings

pub fn setting(d: &Daemon, key: &str) -> Option<String> {
    d.store.lock().unwrap().meta_get(&format!("gateway.{key}")).ok().flatten()
}

pub fn set_setting(d: &Daemon, key: &str, value: &str) -> Result<()> {
    d.store.lock().unwrap().meta_set(&format!("gateway.{key}"), value)
}

pub fn allowed_ranges(d: &Daemon) -> Vec<net::Cidr> {
    setting(d, "allow").unwrap_or_default().split(',').filter_map(net::Cidr::parse).collect()
}

fn port_override(d: &Daemon) -> Option<u16> {
    std::env::var("OVERSEER_GATEWAY_PORT").ok().and_then(|v| v.parse().ok()).or_else(|| setting(d, "port").and_then(|v| v.parse().ok()))
}

pub fn configured_port(d: &Daemon) -> u16 {
    port_override(d).unwrap_or(DEFAULT_PORT)
}

// ------------------------------------------------------------------ on and off

/// Called once when the daemon starts serving: phone access comes back on when it was on.
pub fn start(d: &Arc<Daemon>) {
    let _ = d.gateway.rt.set(tokio::runtime::Handle::current());
    let _ = d.store.lock().unwrap().requests_prune(now_ms());
    stop_stale_advertiser(d);
    power::watch(d.clone());
    push::watch(d.clone());
    match setting(d, "enabled").as_deref() {
        Some("tailnet") => { let _ = tailnet::watch_network(d); }
        Some("1") => {
            if let Err(e) = enable(d, None) { crate::log(&format!("gateway: phone access could not start: {e:#}")); }
            if setting(d, "standalone").as_deref() == Some("1") { let _ = tailnet::watch_network(d); }
        }
        _ => (),
    }
}

fn listen(d: &Arc<Daemon>, route: Route, port: u16) -> Result<Value> {
    let identity = d.gateway.identity()?;
    let handle = d.gateway.handle()?;
    let _runtime = handle.enter();
    let socket = tokio::net::TcpSocket::new_v4()?;
    let host = match route {
        Route::Lan => Ipv4Addr::UNSPECIFIED,
        Route::Tailnet(ip) => {
            #[cfg(target_os = "macos")]
            tailnet::pin(&socket, ip)?;
            ip
        }
    };
    socket.set_reuseaddr(true)?;
    socket.bind(SocketAddr::new(host.into(), port)).with_context(|| format!("port {port} is not available"))?;
    let listener = socket.listen(128)?;
    let actual = listener.local_addr()?.port();
    let (stop, stop_rx) = watch::channel(false);
    let mdns = if route == Route::Lan { advertise(actual, &identity.fingerprint()) } else { None };
    *d.gateway.listening.lock().unwrap() = Some(Listening { port: actual, route, stop, mdns });
    handle.spawn(accept_loop(d.clone(), listener, route, stop_rx));
    if let Err(error) = d.emit(None, None, "gateway_state", "gateway", "exact", json!({"state":"on", "port":actual, "fingerprint":identity.fingerprint()})) {
        stop_listening(d, "off")?;
        return Err(error);
    }
    Ok(json!({"enabled":true, "port":actual, "fingerprint":identity.fingerprint(), "changed":true}))
}

pub fn enable(d: &Arc<Daemon>, port: Option<u16>) -> Result<Value> {
    let stopping = d.gateway.shutting_down.lock().unwrap();
    anyhow::ensure!(!*stopping, "daemon is shutting down");
    if let Some(l) = d.gateway.listening.lock().unwrap().as_ref() {
        return Ok(json!({"enabled":true, "port":l.port, "fingerprint":d.gateway.identity()?.fingerprint(), "changed":false}));
    }
    // A legacy client cannot widen automatic Tailnet access by calling gateway.enable.
    anyhow::ensure!(d.store.lock().unwrap().meta_get("gateway.enabled")?.as_deref() != Some("tailnet"),
        "Tailnet access is on. Connect Tailscale on this Mac.");
    let wanted = port.unwrap_or_else(|| configured_port(d));
    let out = listen(d, Route::Lan, wanted)?;
    if let Err(err) = set_setting(d, "enabled", "1") {
        stop_listening(d, "off")?;
        return Err(err);
    }
    if port.is_some() && wanted != 0 { set_setting(d, "port", &wanted.to_string())?; }
    d.gateway.network_wake.notify_one();
    Ok(out)
}

/// Retire the process we spawned before exiting without changing saved phone access.
pub fn retire_for_shutdown(d: &Daemon) -> Result<()> {
    let mut shutting_down = d.gateway.shutting_down.lock().unwrap();
    if let Some(listener) = d.gateway.listening.lock().unwrap().as_mut() {
        retire_advertiser(&mut listener.mdns, &mdns_pid_file())?;
    }
    *shutting_down = true;
    d.gateway.network_wake.notify_one();
    Ok(())
}

fn retire_advertiser(child: &mut Option<std::process::Child>, receipt: &std::path::Path) -> Result<()> {
    let Some(process) = child.as_mut() else { return Ok(()); };
    if process.try_wait()?.is_none() {
        if let Err(error) = process.kill() {
            if process.try_wait()?.is_none() {
                return Err(error).context("stop discovery advertiser");
            }
        }
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(1);
        while process.try_wait()?.is_none() {
            anyhow::ensure!(std::time::Instant::now() < deadline, "discovery advertiser did not exit");
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }
    *child = None;
    mdns::forget(receipt);
    Ok(())
}

#[cfg(test)]
#[test]
fn retirement_reaps_owned_advertiser_before_forgetting_receipt() {
    let dir = tempfile::tempdir().unwrap();
    let receipt = dir.path().join("advertiser.pid");
    std::fs::write(&receipt, b"owned fixture").unwrap();
    let process = std::process::Command::new("/bin/sleep").arg("30").spawn().unwrap();
    let pid = process.id();
    let mut child = Some(process);
    retire_advertiser(&mut child, &receipt).unwrap();
    assert!(child.is_none());
    assert!(!receipt.exists());
    assert_eq!(unsafe { libc::kill(pid as libc::pid_t, 0) }, -1);
}

pub fn disable(d: &Arc<Daemon>) -> Result<Value> {
    let _operation = d.gateway.shutting_down.lock().unwrap();
    let changed = d.store.lock().unwrap().meta_get("gateway.enabled")?.as_deref() != Some("0");
    set_setting(d, "enabled", "0")?;
    d.gateway.network.lock().unwrap().take();
    d.gateway.bind_failed.store(false, Ordering::Relaxed);
    d.gateway.network_wake.notify_one();
    let closed = stop_listening(d, "off")?;
    if changed { d.emit(None, None, "gateway_state", "gateway", "exact", json!({"state":"off", "closed":closed}))?; }
    Ok(json!({"enabled":false, "changed":changed, "closed":closed}))
}

fn stop_listening(d: &Arc<Daemon>, state: &str) -> Result<usize> {
    let listener = d.gateway.listening.lock().unwrap().take();
    let advertisement = if let Some(mut listener) = listener {
        listener.stop.send_replace(true);
        retire_advertiser(&mut listener.mdns, &mdns_pid_file())
    } else { Ok(()) };
    d.gateway.pairing.lock().unwrap().take();
    d.gateway.address_requests.lock().unwrap().clear();
    let closed = end_sessions(d, |_| true, state);
    advertisement?;
    Ok(closed)
}

fn addresses(d: &Daemon, route: Route) -> Vec<String> {
    if let Route::Tailnet(ip) = route { return vec![ip.to_string()]; }
    let mut addresses = net::local_addresses();
    if let Some(network) = d.gateway.network.lock().unwrap().as_ref() {
        addresses.insert(0, network.local.to_string());
    }
    addresses
}

/// Tells the matching sessions why, then closes them. Returns how many.
pub fn end_sessions(d: &Arc<Daemon>, which: impl Fn(&Session) -> bool, state: &str) -> usize {
    let targets: Vec<(mpsc::Sender<Value>, watch::Sender<bool>)> = d.gateway.sessions.lock().unwrap().values().filter(|s| which(s)).map(|s| (s.tx.clone(), s.close.clone())).collect();
    let n = targets.len();
    if n == 0 { return 0; }
    for (tx, _) in &targets {
        let _ = tx.try_send(json!({"method": "gateway", "params": {"state": state}}));
    }
    if let Ok(handle) = d.gateway.handle() {
        handle.spawn(async move {
            tokio::time::sleep(NOTICE_GRACE).await;
            for (_, close) in targets {
                let _ = close.send(true);
            }
        });
    }
    n
}

// ------------------------------------------------------------------ discovery

fn mdns_pid_file() -> std::path::PathBuf {
    paths::data_dir().join("gateway").join("advertiser.pid")
}

fn advertiser_host() -> String {
    // Integration tests on this Mac can coexist with its production service
    // name while exercising the same standard DNS-SD type and ownership path.
    #[cfg(debug_assertions)]
    if let Ok(host) = crate::test_hooks::var("OVERSEER_TEST_MDNS_HOST") {
        return host;
    }
    net::host_name()
}

/// Advertises the authoritative standard/dev service while phone access is on.
fn advertise(port: u16, fingerprint: &str) -> Option<std::process::Child> {
    if std::env::var("OVERSEER_GATEWAY_MDNS").as_deref() == Ok("off") {
        return None;
    }
    let registration = mdns::registration(paths::instance().as_deref(), &advertiser_host(), port, fingerprint, cfg!(target_os = "macos"));
    let mut cmd = std::process::Command::new(&registration.program);
    cmd.args(&registration.args);
    match cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn() {
        Ok(child) => {
            if mdns::remember(&mdns_pid_file(), child.id() as i32, paths::instance().as_deref(), port, fingerprint, registration).is_err() {
                crate::log("gateway: advertiser ownership receipt unavailable; restart cleanup will fail closed");
            }
            Some(child)
        }
        Err(e) => {
            crate::log(&format!("gateway: not advertised on the network: {e}"));
            None
        }
    }
}

/// An advertiser left behind by a daemon that was killed would announce a closed port.
fn stop_stale_advertiser(d: &Daemon) {
    let file = mdns_pid_file();
    // Legacy PID-only receipts do not prove ownership. Keep unverified receipts
    // without signaling anything; the next successful registration replaces them.
    let Some(receipt) = mdns::load(&file) else { return };
    let instance = paths::instance();
    let Ok(identity) = d.gateway.identity() else { return };
    if !mdns::owned(&receipt, instance.as_deref(), &advertiser_host(), &identity.fingerprint(), cfg!(target_os = "macos")) { return; }
    let Some(current) = mdns::process(receipt.pid) else { return };
    if !mdns::matches_process(&receipt, &current) { return; }
    if unsafe { libc::kill(receipt.pid, libc::SIGTERM) } == 0 {
        mdns::forget(&file);
    }
}

// ------------------------------------------------------------------ connections

async fn accept_loop(d: Arc<Daemon>, listener: TcpListener, route: Route, mut stop: watch::Receiver<bool>) {
    let handshakes = Arc::new(tokio::sync::Semaphore::new(max_handshakes()));
    loop {
        tokio::select! {
            _ = stop.changed() => break,
            accepted = listener.accept() => {
                let Ok((stream, addr)) = accepted else { continue };
                let Ok(destination) = stream.local_addr() else { continue };
                if !admit_peer(&d, route, destination.ip(), addr.ip(), test_peer().unwrap_or(addr.ip()), &stop) {
                    continue;
                }
                // Before anything is read: a flood of connections that never finish their
                // handshake cannot hold more than MAX_HANDSHAKES tasks. It is not a failure of
                // this address (a phone behind the same router is not punished for it).
                let Ok(permit) = handshakes.clone().try_acquire_owned() else {
                    crate::log(&format!("gateway: refused {addr}: too many handshakes at once"));
                    continue;
                };
                let _ = stream.set_nodelay(true);
                let d = d.clone();
                let stop = stop.clone();
                tokio::spawn(async move {
                    if let Err(e) = connection(d, stream, addr, route, destination.ip(), stop, permit).await {
                        crate::log(&format!("gateway: {addr}: {e:#}"));
                    }
                });
            }
        }
    }
    crate::log("gateway: phone access is off");
}

fn admit_peer(d: &Daemon, route: Route, dest: IpAddr, peer: IpAddr, seen_as: IpAddr, stop: &watch::Receiver<bool>) -> bool {
    if *stop.borrow() || d.gateway.limited(peer) { return false; }
    if matches!(route, Route::Tailnet(_)) {
        return d.gateway.network.lock().unwrap().as_ref().is_some_and(|n| n.admits(dest, peer) && n.admits(dest, seen_as));
    }
    let ranges = allowed_ranges(d);
    if !net::is_allowed(peer, &ranges) || !net::is_allowed(seen_as, &ranges) {
        if let IpAddr::V4(ip) = seen_as.to_canonical() {
            if ip.octets()[0] == 100 && (64..128).contains(&ip.octets()[1]) {
                local::request_address(d, IpAddr::V4(ip), stop);
            }
        }
        crate::log(&format!("gateway: refused {seen_as}: outside the local network"));
        return false;
    }
    true
}

#[cfg(test)]
mod address_session_test;

fn only_our_path(req: &Request, resp: Response) -> std::result::Result<Response, ErrorResponse> {
    if req.uri().path() == PATH {
        Ok(resp)
    } else {
        let mut no = ErrorResponse::new(None);
        *no.status_mut() = tokio_tungstenite::tungstenite::http::StatusCode::NOT_FOUND;
        Err(no)
    }
}

async fn next_binary(ws: &mut WebSocketStream<impl AsyncRead + AsyncWrite + Unpin + Send + 'static>) -> Option<Vec<u8>> {
    loop {
        match ws.next().await? {
            Ok(Message::Binary(b)) => return Some(b.to_vec()),
            Ok(Message::Ping(_)) | Ok(Message::Pong(_)) => continue,
            _ => return None,
        }
    }
}

/// The framing version, kind and handshake message of a first frame, or `None` when it is
/// not one. Only `noise::FRAME_VERSION` is accepted.
pub fn first_frame(frame: &[u8]) -> Option<(u8, noise::Kind, &[u8])> {
    if frame.len() <= 2 || frame.len() > 4096 || frame[0] != noise::FRAME_VERSION {
        return None;
    }
    Some((frame[0], noise::Kind::from_byte(frame[1])?, &frame[2..]))
}

#[derive(Debug, PartialEq, Eq)]
enum InstancePolicy {
    Standard,
    Exact(String),
}

impl InstancePolicy {
    fn from_hello(hello: &Value) -> std::result::Result<Self, &'static str> {
        match hello.get("instance") {
            Some(Value::Null) => Ok(Self::Standard),
            Some(Value::String(name)) if paths::valid_instance(name) => Ok(Self::Exact(name.clone())),
            Some(Value::String(_)) => Err("the requested development instance is invalid"),
            Some(_) => Err("the requested instance must be a name or null"),
            None => Err("the handshake omitted its instance"),
        }
    }

    fn matches(&self, actual: Option<&str>) -> bool {
        match (self, actual) {
            (Self::Standard, None) => true,
            (Self::Exact(expected), Some(actual)) => expected == actual,
            _ => false,
        }
    }
}

fn clean(text: &str, max: usize) -> String {
    text.chars().filter(|c| !c.is_control()).take(max).collect::<String>().trim().to_string()
}

#[cfg(test)]
mod instance_policy_tests {
    use super::*;

    #[test]
    fn first_frame_accepts_only_the_current_version() {
        let frame = [noise::FRAME_VERSION, noise::KIND_PAIRING, 7];
        let (seen, kind, message) = first_frame(&frame).expect("supported first frame");
        assert_eq!(seen, noise::FRAME_VERSION);
        assert_eq!(kind, noise::Kind::Pairing);
        assert_eq!(message, &[7]);
        for version in [0x00, 0x01, 0x03] {
            assert!(first_frame(&[version, noise::KIND_PAIRING, 7]).is_none(), "{version:#x}");
        }
    }

    #[test]
    fn instance_policy_is_mandatory_and_typed() {
        assert_eq!(InstancePolicy::from_hello(&json!({"instance": null})), Ok(InstancePolicy::Standard));
        assert_eq!(InstancePolicy::from_hello(&json!({"instance": "dev-a"})), Ok(InstancePolicy::Exact("dev-a".into())));
        for hello in [json!({}), json!({"instance": true}), json!({"instance": "a"}), json!({"instance": "dev-A"})] {
            assert!(InstancePolicy::from_hello(&hello).is_err(), "{hello}");
        }
    }
}

/// One accepted connection: the WebSocket upgrade and the Noise handshake under one deadline
/// (`HANDSHAKE_WAIT`), holding one of the `MAX_HANDSHAKES` permits until its session starts.
async fn connection(d: Arc<Daemon>, stream: impl AsyncRead + AsyncWrite + Unpin + Send + 'static, addr: SocketAddr, route: Route, dest: IpAddr, stop: watch::Receiver<bool>, permit: tokio::sync::OwnedSemaphorePermit) -> Result<()> {
    let deadline = tokio::time::Instant::now() + handshake_wait();
    let config = WebSocketConfig::default().max_message_size(Some(70_000)).max_frame_size(Some(70_000));
    let upgrade_by = deadline.min(tokio::time::Instant::now() + UPGRADE_WAIT);
    let mut ws = match tokio::time::timeout_at(upgrade_by, tokio_tungstenite::accept_hdr_async_with_config(stream, only_our_path, Some(config))).await {
        Ok(Ok(ws)) => ws,
        _ => {
            d.gateway.failed(addr, "no WebSocket upgrade");
            return Ok(());
        }
    };
    let first_by = deadline.min(tokio::time::Instant::now() + FIRST_FRAME_WAIT);
    let Some(first) = tokio::time::timeout_at(first_by, next_binary(&mut ws)).await.ok().flatten() else {
        d.gateway.failed(addr, "no handshake");
        return Ok(());
    };
    let Some((frame_version, kind, message1)) = first_frame(&first) else {
        d.gateway.failed(addr, "malformed handshake");
        return Ok(());
    };
    let identity = d.gateway.identity()?;
    let mut payload = vec![0u8; first.len()];
    let (mut handshake, device) = match kind {
        noise::Kind::Session => {
            let mut hs = noise::responder_version(kind, frame_version, &identity.private, None)?;
            let Ok(n) = hs.read_message(message1, &mut payload) else {
                d.gateway.failed(addr, "the handshake did not decrypt");
                return Ok(());
            };
            let hello: Value = serde_json::from_slice(&payload[..n]).unwrap_or(Value::Null);
            if let Err(reason) = enforce_instance_policy(&hello) {
                d.gateway.failed(addr, reason);
                return tell_instance_mismatch(hs, ws, &identity, reason).await;
            }
            let key = noise::hex(hs.get_remote_static().unwrap_or_default());
            let device = d.store.lock().unwrap().device_by_key(&key)?;
            let Some(device) = device else {
                d.gateway.failed(addr, "unknown device");
                return Ok(());
            };
            if device.revoked_ms.is_some() {
                // A phone that was removed while it was away must learn it, or it would try
                // forever. Only the holder of the paired key can read this: the handshake is
                // completed, the notice is sent, and nothing else is ever answered.
                crate::log(&format!("gateway: {addr}: \"{}\" was removed on the Mac and was told so", device.name));
                return tell_revoked(hs, ws, &device, &identity).await;
            }
            let counter = hello["counter"].as_i64().unwrap_or(0);
            let app = hello["app"].as_str().map(|a| clean(a, 40));
            if !d.store.lock().unwrap().device_accept_counter(&device.id, counter, now_ms(), &addr.ip().to_string(), app.as_deref())? {
                d.gateway.failed(addr, "a replayed handshake");
                return Ok(());
            }
            (hs, device)
        }
        noise::Kind::Pairing => {
            let psk = match d.gateway.pairing.lock().unwrap().as_ref() {
                Some(p) if p.accepts_attempts() => p.psk,
                _ => {
                    d.gateway.failed(addr, "pairing is not open");
                    return Ok(());
                }
            };
            let mut hs = noise::responder_version(kind, frame_version, &identity.private, Some(&psk))?;
            let Ok(n) = hs.read_message(message1, &mut payload) else {
                let closed = {
                    let mut guard = d.gateway.pairing.lock().unwrap();
                    let closed = guard.as_mut().map(|p| {
                        p.failures += 1;
                        p.failures >= pairing::MAX_FAILURES
                    });
                    if closed == Some(true) {
                        *guard = None;
                    }
                    closed == Some(true)
                };
                if closed {
                    d.emit(None, None, "pairing_closed", "gateway", "exact", json!({"reason": "too many failed attempts"}))?;
                }
                d.gateway.failed(addr, "a wrong pairing secret");
                return Ok(());
            };
            let hello: Value = serde_json::from_slice(&payload[..n]).unwrap_or(Value::Null);
            if let Err(reason) = enforce_instance_policy(&hello) {
                d.gateway.failed(addr, reason);
                return tell_instance_mismatch(hs, ws, &identity, reason).await;
            }
            let key = hs.get_remote_static().unwrap_or_default().to_vec();
            let name = clean(hello["name"].as_str().unwrap_or("Phone"), 60);
            let name = if name.is_empty() { "Phone".to_string() } else { name };
            let platform = match hello["platform"].as_str() {
                Some("ios") => "ios",
                Some("android") => "android",
                _ => "other",
            };
            if d.store.lock().unwrap().device_by_key(&noise::hex(&key))?.is_some() {
                d.gateway.failed(addr, "this device key was paired before");
                return Ok(());
            }
            let request = uuid::Uuid::new_v4().to_string();
            let (decide, decided) = oneshot::channel();
            let opened_with = psk;
            {
                let mut guard = d.gateway.pairing.lock().unwrap();
                let Some(p) = guard.as_mut().filter(|p| p.psk == opened_with && p.accepts_attempts()) else {
                    drop(guard);
                    d.gateway.failed(addr, "the pairing secret was used already");
                    return Ok(());
                };
                p.used = true;
                p.pending.insert(request.clone(), pairing::Pending { name: name.clone(), platform: platform.into(), addr: addr.ip().to_string(), fingerprint: noise::fingerprint(&key), decide });
            }
            d.emit(None, None, "pairing_request", "gateway", "exact", json!({"request": request, "name": name, "platform": platform, "address": addr.ip().to_string(), "fingerprint": noise::fingerprint(&key), "wait_ms": pairing::confirm_wait().as_millis() as u64}))?;
            let accepted = matches!(tokio::time::timeout(pairing::confirm_wait(), decided).await, Ok(Ok(true)));
            {
                // This request's pairing is over. One that was opened since is left alone.
                let mut guard = d.gateway.pairing.lock().unwrap();
                if guard.as_ref().is_some_and(|p| p.psk == opened_with) {
                    *guard = None;
                }
            }
            if !accepted {
                d.emit(None, None, "pairing_closed", "gateway", "exact", json!({"reason": "declined or not confirmed", "request": request, "name": name}))?;
                crate::log(&format!("gateway: {addr}: pairing of \"{name}\" was not confirmed"));
                return Ok(());
            }
            let device = Device {
                id: uuid::Uuid::new_v4().to_string(),
                name,
                platform: platform.into(),
                public_key: noise::hex(&key),
                scope: classes::Scope::Full.as_str().into(),
                paired_ms: now_ms(),
                last_seen_ms: Some(now_ms()),
                last_addr: Some(addr.ip().to_string()),
                last_counter: hello["counter"].as_i64().unwrap_or(0),
                revoked_ms: None,
                notifications: Value::Null,
                app: hello["app"].as_str().map(|a| clean(a, 40)),
            };
            {
                let _operation = d.gateway.shutting_down.lock().unwrap();
                if !admit_peer(&d, route, dest, addr.ip(), addr.ip(), &stop) { return Ok(()); }
                d.store.lock().unwrap().insert_device(&device)?;
            }
            d.emit(None, None, "device_paired", "gateway", "exact", json!({"device": device.id, "name": device.name, "platform": device.platform, "scope": device.scope}))?;
            (hs, device)
        }
    };
    let reply = json!({"protocol": crate::server::PROTOCOL_VERSION, "instance": paths::instance(), "device": device.id, "scope": device.scope, "gateway": net::host_name(), "fingerprint": identity.fingerprint()}).to_string();
    let mut message = vec![0u8; reply.len() + 128];
    let n = handshake.write_message(reply.as_bytes(), &mut message)?;
    message.truncate(n);
    // A peer that does not take the reply does not keep its permit (a pairing waited for the
    // owner, so its reply gets a deadline of its own).
    let reply_by = deadline.max(tokio::time::Instant::now() + handshake_wait().min(Duration::from_secs(5)));
    if tokio::time::timeout_at(reply_by, ws.send(Message::Binary(message.into()))).await.map_err(|_| anyhow::anyhow!("the handshake reply was not taken in time"))?.is_err() {
        return Ok(());
    }
    let transport = handshake.into_transport_mode()?;
    drop(permit);
    session(d, device, transport, ws, addr, route, dest, stop).await
}

fn enforce_instance_policy(hello: &Value) -> std::result::Result<(), &'static str> {
    let policy = InstancePolicy::from_hello(hello)?;
    if policy.matches(paths::instance().as_deref()) {
        Ok(())
    } else {
        Err("this phone is pinned to another Overseer instance")
    }
}

/// Completes the authenticated handshake with the authoritative identity, then closes before
/// pairing or session state can change.
async fn tell_instance_mismatch(
    mut handshake: snow::HandshakeState,
    mut ws: WebSocketStream<impl AsyncRead + AsyncWrite + Unpin + Send + 'static>,
    identity: &Identity,
    reason: &str,
) -> Result<()> {
    let reply = json!({
        "protocol": crate::server::PROTOCOL_VERSION,
        "instance": paths::instance(),
        "fingerprint": identity.fingerprint(),
        "error": {"code": "instance_mismatch", "message": reason},
    })
    .to_string();
    let mut message = vec![0u8; reply.len() + 128];
    let n = handshake.write_message(reply.as_bytes(), &mut message)?;
    message.truncate(n);
    ws.send(Message::Binary(message.into())).await?;
    let _ = ws.close(None).await;
    Ok(())
}

/// Completes the handshake of a revoked device, tells it, and closes.
async fn tell_revoked(mut handshake: snow::HandshakeState, mut ws: WebSocketStream<impl AsyncRead + AsyncWrite + Unpin + Send + 'static>, device: &Device, identity: &Identity) -> Result<()> {
    let reply = json!({"protocol": crate::server::PROTOCOL_VERSION, "instance": paths::instance(), "device": device.id, "scope": "revoked", "gateway": net::host_name(), "fingerprint": identity.fingerprint()}).to_string();
    let mut message = vec![0u8; reply.len() + 128];
    let n = handshake.write_message(reply.as_bytes(), &mut message)?;
    message.truncate(n);
    ws.send(Message::Binary(message.into())).await?;
    let mut transport = handshake.into_transport_mode()?;
    for frame in noise::seal(&mut transport, json!({"method": "gateway", "params": {"state": "revoked"}}).to_string().as_bytes())? {
        ws.send(Message::Binary(frame.into())).await?;
    }
    let _ = ws.close(None).await;
    Ok(())
}

async fn session(d: Arc<Daemon>, device: Device, transport: snow::TransportState, ws: WebSocketStream<impl AsyncRead + AsyncWrite + Unpin + Send + 'static>, addr: SocketAddr, route: Route, dest: IpAddr, stop: watch::Receiver<bool>) -> Result<()> {
    let (mut sink, mut stream) = ws.split();
    let transport = Arc::new(Mutex::new(transport));
    let (tx, mut rx) = mpsc::channel::<Value>(1024);
    let (close, mut closed) = watch::channel(false);
    let id = d.gateway.next_session.fetch_add(1, Ordering::SeqCst);
    d.gateway.sessions.lock().unwrap().insert(id, Session { device_id: device.id.clone(), device_name: device.name.clone(), addr: addr.ip().to_string(), since_ms: now_ms(), tx: tx.clone(), close });
    // Revoked, or phone access turned off, between the handshake and here.
    let still_welcome = admit_peer(&d, route, dest, addr.ip(), addr.ip(), &stop) && d.store.lock().unwrap().device(&device.id)?.is_some_and(|dev| dev.revoked_ms.is_none());
    d.emit(None, None, "gateway_sessions", "gateway", "exact", json!({"sessions": d.gateway.session_count(), "device": device.id, "name": device.name, "change": "connected"}))?;
    crate::log(&format!("gateway: \"{}\" connected from {addr}", device.name));

    let sealing = transport.clone();
    let writer = tokio::spawn(async move {
        while let Some(message) = rx.recv().await {
            let frames = {
                let mut t = sealing.lock().unwrap();
                noise::seal(&mut t, message.to_string().as_bytes())
            };
            let Ok(frames) = frames else { break };
            for frame in frames {
                if sink.send(Message::Binary(frame.into())).await.is_err() {
                    return;
                }
            }
        }
        let _ = sink.close().await;
    });

    let ctx = remote::Ctx { device_id: device.id.clone(), device_name: device.name.clone() };
    let mut opener = noise::Opener::new(crate::server::MAX_REQUEST_BYTES as usize);
    let mut why = "closed by the device";
    while still_welcome {
        tokio::select! {
            _ = closed.changed() => { why = "closed by the Mac"; break }
            next = tokio::time::timeout(idle(), stream.next()) => match next {
                Err(_) => { why = "silent for a minute"; break }
                // React Native's WebSocket on Android sends its "ping" as an empty binary message.
                // A sealed frame is never empty (it carries at least its tag), so an empty one says
                // only that the phone is there; closing on it cut every Android session each 20 s.
                Ok(Some(Ok(Message::Binary(frame)))) if frame.is_empty() => {}
                Ok(Some(Ok(Message::Binary(frame)))) => {
                    let joined = {
                        let mut t = transport.lock().unwrap();
                        opener.open(&mut t, &frame)
                    };
                    match joined {
                        Ok(Some(message)) => remote::handle(&d, &ctx, message, &tx).await,
                        Ok(None) => {}
                        Err(_) => { why = "a frame that did not decrypt"; break }
                    }
                }
                Ok(Some(Ok(Message::Ping(_)))) | Ok(Some(Ok(Message::Pong(_)))) => {}
                Ok(Some(Err(_))) => { why = "the connection was lost"; break }
                _ => break,
            },
        }
    }
    d.gateway.sessions.lock().unwrap().remove(&id);
    drop(tx);
    writer.abort();
    let _ = d.store.lock().unwrap().device_touch(&device.id, now_ms());
    let _ = d.emit(None, None, "gateway_sessions", "gateway", "exact", json!({"sessions": d.gateway.session_count(), "device": device.id, "name": device.name, "change": "disconnected"}));
    crate::log(&format!("gateway: \"{}\" disconnected ({why})", device.name));
    Ok(())
}

impl Inflight {
    fn new() -> Self {
        Self { reply: Mutex::new(None), done: Condvar::new() }
    }

    fn finish(&self, reply: Value) {
        *self.reply.lock().unwrap() = Some(reply);
        self.done.notify_all();
    }

    fn wait(&self) -> Value {
        let mut guard = self.reply.lock().unwrap();
        while guard.is_none() {
            guard = self.done.wait(guard).unwrap();
        }
        guard.clone().unwrap()
    }
}

/// Runs a changing request at most once per device and request id, and answers every retry
/// with the first outcome. The returned value is the body of the reply: `result` or `error`.
pub fn once(d: &Arc<Daemon>, device: &str, request_id: &str, method: &str, run: impl FnOnce() -> Value) -> Value {
    let key = (device.to_string(), request_id.to_string());
    let (entry, first) = {
        let mut map = d.gateway.inflight.lock().unwrap();
        match map.get(&key) {
            Some(e) => (e.clone(), false),
            None => {
                let e = Arc::new(Inflight::new());
                map.insert(key.clone(), e.clone());
                (e, true)
            }
        }
    };
    if !first {
        return entry.wait();
    }
    let claim = d.store.lock().unwrap().request_claim(device, request_id, method, now_ms());
    let reply = match claim {
        Err(e) => json!({"error": {"code": "failed", "message": e.to_string()}}),
        Ok(devices::Earlier::Done(earlier)) => {
            let same = d.store.lock().unwrap().request_method(device, request_id).ok().flatten().as_deref() == Some(method);
            if same {
                earlier
            } else {
                json!({"error": {"code": "request_id_reused", "message": "this request id was used for another action"}})
            }
        }
        Ok(devices::Earlier::Interrupted) => json!({"error": {"code": "outcome_unknown", "message": "the Mac stopped while this was running, so it was not run again; check the agent before sending it again"}}),
        Ok(devices::Earlier::New) => {
            let reply = run();
            let _ = d.store.lock().unwrap().request_store(device, request_id, &reply);
            reply
        }
    };
    entry.finish(reply.clone());
    d.gateway.inflight.lock().unwrap().remove(&key);
    reply
}

#[cfg(test)]
mod fuzz {
    //! A fuzz test of the handshake and the frame parser (AC-130): random, mutated, truncated and
    //! oversized input. Nothing may crash, nothing may be accepted, and nothing may be answered.
    //! Seeded; a failure names its round.
    use super::*;

    struct Rng(u64);

    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0
        }

        fn below(&mut self, n: usize) -> usize {
            (self.next() % n.max(1) as u64) as usize
        }

        fn bytes(&mut self, len: usize) -> Vec<u8> {
            (0..len).map(|_| self.next() as u8).collect()
        }
    }

    fn mutate(rng: &mut Rng, good: &[u8]) -> Vec<u8> {
        let mut out = good.to_vec();
        match rng.below(6) {
            0 => {
                let at = rng.below(out.len());
                out[at] ^= 1 << rng.below(8);
            }
            1 => out.truncate(rng.below(out.len())),
            2 => {
                let n = 1 + rng.below(64);
                out.extend(rng.bytes(n));
            }
            3 => {
                let at = rng.below(out.len());
                out.insert(at, rng.next() as u8);
            }
            4 => {
                let (a, b) = (rng.below(out.len()), rng.below(out.len()));
                out.swap(a, b);
            }
            _ => {
                let at = rng.below(out.len());
                let n = rng.below(out.len() - at).max(1);
                let noise = rng.bytes(n);
                out[at..at + n].copy_from_slice(&noise);
            }
        }
        out
    }

    /// The evidence file is written only when asked, so an ordinary test run leaves it alone.
    fn write_log(name: &str, text: &str) {
        if std::env::var_os("OVERSEER_WRITE_EVIDENCE").is_none() {
            return;
        }
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../docs/verification/evidence/phone/daemon");
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::write(dir.join(name), text);
    }

    #[test]
    fn the_handshake_and_the_frame_parser_survive_fuzzing() {
        let started = Instant::now();
        // The full run is the optimized build's; an ordinary debug run does a fortieth of it.
        let scale: u64 = if cfg!(debug_assertions) { 40 } else { 1 };
        let seed = 0x0_5EED_2026_0926u64;
        let mut rng = Rng(seed);
        // Keys from the seed, so every run sees the same inputs.
        let pair = |rng: &mut Rng| {
            let private = rng.bytes(32);
            noise::Keypair { public: public_of(&private), private }
        };
        let gateway = pair(&mut rng);
        let phone = pair(&mut rng);
        let secret = [9u8; 16];
        let psk = noise::psk_from_secret(&secret);
        let payload = br#"{"device":"d","name":"Fuzz","platform":"ios","app":"0","counter":1}"#;
        let (mut accepted_handshakes, mut rejected_handshakes, mut first_frames_rejected, mut first_frames_parsed) = (0u64, 0u64, 0u64, 0u64);

        // 1. First frames: random bytes of every length, and mutations of good ones.
        let mut good = Vec::new();
        for kind in [noise::Kind::Session, noise::Kind::Pairing] {
            let mut hs = noise::initiator(kind, &phone.private, &gateway.public, if kind == noise::Kind::Pairing { Some(&psk) } else { None }).unwrap();
            let mut m1 = vec![0u8; 1024];
            let n = hs.write_message(payload, &mut m1).unwrap();
            let mut frame = vec![noise::FRAME_VERSION, if kind == noise::Kind::Session { noise::KIND_SESSION } else { noise::KIND_PAIRING }];
            frame.extend_from_slice(&m1[..n]);
            good.push((kind, frame));
        }
        for round in 0..200_000 / scale {
            let (kind, base) = &good[rng.below(2)];
            let frame = if round % 3 == 0 { let n = rng.below(5000); rng.bytes(n) } else { mutate(&mut rng, base) };
            let Some((seen_version, seen_kind, message)) = first_frame(&frame) else {
                first_frames_rejected += 1;
                continue;
            };
            first_frames_parsed += 1;
            let mut hs = noise::responder(seen_kind, &gateway.private, if seen_kind == noise::Kind::Pairing { Some(&psk) } else { None }).unwrap();
            let mut out = vec![0u8; frame.len() + 64];
            match hs.read_message(message, &mut out) {
                Ok(n) => {
                    // Only the untouched message may be accepted: anything else that decrypts is a break.
                    assert!(frame == *base && seen_version == noise::FRAME_VERSION && seen_kind == *kind, "seed {seed:#x} round {round}: a changed handshake was accepted");
                    assert_eq!(&out[..n], payload);
                    accepted_handshakes += 1;
                }
                Err(_) => rejected_handshakes += 1,
            }
        }

        // 2. Transport frames after a good handshake: random and mutated frames never open.
        let mut i = noise::initiator(noise::Kind::Session, &phone.private, &gateway.public, None).unwrap();
        let mut r = noise::responder(noise::Kind::Session, &gateway.private, None).unwrap();
        let (mut a, mut b) = (vec![0u8; 1024], vec![0u8; 1024]);
        let n = i.write_message(payload, &mut a).unwrap();
        r.read_message(&a[..n], &mut b).unwrap();
        let n = r.write_message(b"{}", &mut a).unwrap();
        i.read_message(&a[..n], &mut b).unwrap();
        let (mut phone_side, mut gateway_side) = (i.into_transport_mode().unwrap(), r.into_transport_mode().unwrap());
        let (mut frames_rejected, mut frames_opened) = (0u64, 0u64);
        for round in 0..100_000 / scale {
            let n = rng.below(300);
            let message = rng.bytes(n);
            let frames = noise::seal(&mut phone_side, &message).unwrap();
            let mut opener = noise::Opener::new(1 << 20);
            let bad = if round % 4 == 0 { let n = rng.below(70_000); rng.bytes(n) } else { mutate(&mut rng, &frames[0]) };
            if bad != frames[0] {
                assert!(opener.open(&mut gateway_side, &bad).is_err(), "seed {seed:#x} round {round}: a changed frame opened");
                frames_rejected += 1;
            }
            // The real frame still opens afterwards: a bad frame does not move the counters.
            let mut opener = noise::Opener::new(1 << 20);
            let mut joined = None;
            for f in &frames {
                joined = opener.open(&mut gateway_side, f).unwrap();
            }
            assert_eq!(joined.unwrap(), message, "seed {seed:#x} round {round}");
            frames_opened += 1;
        }

        // 3. The pairing code and the address rules with random text.
        for _ in 0..50_000 / scale {
            let n = rng.below(40);
            let text = String::from_utf8_lossy(&rng.bytes(n)).to_string();
            let _ = net::Cidr::parse(&text);
            let _ = base32::decode(&text);
            let _ = classes::class_of(&text);
            let _ = clean(&text, 60);
        }
        let log = [
            "fuzz of the gateway's handshake and frame parser (AC-130)".to_string(),
            format!("seed {seed:#x} for the static keys and the mutations; each handshake's own one-time keys are fresh, so counts differ a little between runs"),
            String::new(),
            format!("first frames: {} inputs (random bytes of 0 to 5000, and mutated good handshakes)", 200_000 / scale),
            format!("  refused by the frame parser: {first_frames_rejected}"),
            format!("  parsed and given to the handshake: {first_frames_parsed}"),
            format!("  handshakes refused: {rejected_handshakes}"),
            format!("  handshakes accepted: {accepted_handshakes} (each one byte for byte the untouched message)"),
            String::new(),
            format!("transport frames: {} rounds (random bytes of 0 to 70000, and mutated good frames)", 100_000 / scale),
            format!("  changed frames refused: {frames_rejected}"),
            format!("  untouched frames opened afterwards: {frames_opened}"),
            String::new(),
            format!("other parsers: {} random texts through the range, base32, method class and name cleaning", 50_000 / scale),
            String::new(),
            "crashes: 0".to_string(),
            "changed input accepted: 0".to_string(),
            format!("time: {:.1} s", started.elapsed().as_secs_f64()),
            String::new(),
        ]
        .join("\n");
        write_log("fuzz.log", &log);
        println!("{log}");
        assert_eq!(first_frames_rejected + first_frames_parsed, 200_000 / scale);
    }
}
