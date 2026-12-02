//! Automatic phone access uses the local Tailscale client's network map. No subnet
//! routes, DNS records, environment-supplied addresses or advertised endpoints grant access.
use super::*;
use serde::Deserialize;
use std::collections::HashSet;
use std::net::Ipv4Addr;
use std::process::Stdio;
use tokio::io::AsyncReadExt;

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Network {
    pub local: Ipv4Addr,
    peers: HashSet<Ipv4Addr>,
}

#[derive(Deserialize)]
struct Node {
    #[serde(rename = "TailscaleIPs", default)]
    ips: Option<Vec<IpAddr>>,
    #[serde(rename = "Expired", default)]
    expired: bool,
}

#[derive(Deserialize)]
struct Status {
    #[serde(rename = "BackendState")]
    state: String,
    #[serde(rename = "Self")]
    this: Node,
    #[serde(rename = "Peer")]
    peers: Option<HashMap<String, Node>>,
}

fn ipv4(ip: IpAddr) -> Option<Ipv4Addr> {
    let IpAddr::V4(ip) = ip else { return None };
    let [a, b, _, _] = ip.octets();
    (a == 100 && (64..128).contains(&b)).then_some(ip)
}

impl Network {
    pub(super) fn parse(bytes: &[u8]) -> Option<Self> {
        let status: Status = serde_json::from_slice(bytes).ok()?;
        if status.state != "Running" || status.this.expired {
            return None;
        }
        let local = status.this.ips?.into_iter().find_map(ipv4)?;
        let peers = status
            .peers
            .unwrap_or_default()
            .into_values()
            .filter(|peer| !peer.expired)
            .flat_map(|n| n.ips.into_iter().flatten())
            .filter_map(ipv4)
            .filter(|ip| *ip != local)
            .collect();
        Some(Self { local, peers })
    }

    pub(super) fn admits(&self, destination: IpAddr, peer: IpAddr) -> bool {
        destination.to_canonical() == IpAddr::V4(self.local)
            && ipv4(peer.to_canonical()).is_some_and(|p| self.peers.contains(&p))
    }
}

async fn discover() -> Option<Network> {
    const LIMIT: u64 = 8 * 1024 * 1024;
    let cli = [
        "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
        "/opt/homebrew/bin/tailscale",
        "/usr/local/bin/tailscale",
        "/usr/bin/tailscale",
    ]
    .into_iter()
    .find(|path| std::path::Path::new(path).is_file())?;
    tokio::time::timeout(Duration::from_secs(4), async {
        let mut cmd = tokio::process::Command::new(cli);
        cmd.env_clear()
            .env("TAILSCALE_BE_CLI", "1")
            .env("PATH", "/usr/bin:/bin");
        for key in ["HOME", "USER", "LOGNAME", "TMPDIR"] {
            if let Some(value) = std::env::var_os(key) {
                cmd.env(key, value);
            }
        }
        let mut child = cmd
            .args(["status", "--json"])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .ok()?;
        let mut bytes = Vec::new();
        child
            .stdout
            .take()?
            .take(LIMIT + 1)
            .read_to_end(&mut bytes)
            .await
            .ok()?;
        if bytes.len() as u64 > LIMIT || !child.wait().await.ok()?.success() {
            return None;
        }
        Network::parse(&bytes)
    })
    .await
    .ok()
    .flatten()
}

/// Standalone registers its default once per connection. An explicit off survives
/// reconnects, daemon restarts and upgrades. A named dev instance keeps its own policy.
pub(super) fn configure(d: &Arc<Daemon>, initial: bool) -> Result<()> {
    anyhow::ensure!(
        paths::instance().is_none(),
        "automatic Tailnet access requires the standard standalone daemon"
    );
    {
        let stopping = d.gateway.shutting_down.lock().unwrap();
        anyhow::ensure!(!*stopping, "daemon is shutting down");
        let store = d.store.lock().unwrap();
        let saved = store.meta_get("gateway.enabled")?;
        if initial && store.meta_get("gateway.standalone")?.as_deref() != Some("1") {
            store.meta_set("gateway.standalone", "1")?;
        }
        if saved.is_none() || (!initial && saved.as_deref() == Some("0")) {
            store.meta_set("gateway.enabled", "tailnet")?;
        }
    }
    watch_network(d)?;
    d.gateway.network_wake.notify_one();
    Ok(())
}

pub(super) fn watch_network(d: &Arc<Daemon>) -> Result<()> {
    anyhow::ensure!(
        paths::instance().is_none(),
        "Tailnet access belongs to the standard standalone daemon"
    );
    let runtime = d.gateway.handle()?;
    d.gateway.network_worker.get_or_init(|| {
        let daemon = Arc::downgrade(d);
        let wake = d.gateway.network_wake.clone();
        runtime.spawn(async move {
            loop {
                let Some(d) = daemon.upgrade() else { return };
                if *d.gateway.shutting_down.lock().unwrap() {
                    return;
                }
                let enabled = matches!(setting(&d, "enabled").as_deref(), Some("tailnet" | "1"));
                if enabled {
                    let snapshot = discover().await;
                    let _ = reconcile(&d, snapshot);
                }
                drop(d);
                if enabled {
                    tokio::select! {
                        _ = wake.notified() => (),
                        _ = tokio::time::sleep(Duration::from_secs(15)) => (),
                    }
                } else {
                    wake.notified().await;
                }
            }
        });
    });
    Ok(())
}

pub(super) fn reconcile(d: &Arc<Daemon>, network: Option<Network>) -> Result<()> {
    reconcile_with(d, network, listen)
}

// A pairing code pins its port. Choose the alternate only before the first pairing,
// on the same tunnel address, and remember it before any code can be issued.
fn open_listener(
    d: &Arc<Daemon>,
    route: Route,
    mut open: impl FnMut(&Arc<Daemon>, Route, u16) -> Result<Value>,
) -> Result<()> {
    let explicit = port_override(d);
    let Err(error) = open(d, route, explicit.unwrap_or(DEFAULT_PORT)) else {
        return Ok(());
    };
    let busy = error
        .downcast_ref::<std::io::Error>()
        .is_some_and(|e| e.kind() == std::io::ErrorKind::AddrInUse);
    if !busy
        || explicit.is_some()
        || d.store
            .lock()
            .unwrap()
            .devices()?
            .iter()
            .any(|d| d.revoked_ms.is_none())
    {
        return Err(error);
    }
    let alternate = DEFAULT_PORT + 1;
    open(d, route, alternate)?;
    if let Err(error) = set_setting(d, "port", &alternate.to_string()) {
        stop_listening(d, "off")?;
        return Err(error);
    }
    Ok(())
}

pub(super) fn reconcile_with(
    d: &Arc<Daemon>,
    network: Option<Network>,
    open: impl FnMut(&Arc<Daemon>, Route, u16) -> Result<Value>,
) -> Result<()> {
    let stopping = d.gateway.shutting_down.lock().unwrap();
    if *stopping {
        return Ok(());
    }
    let mode = d.store.lock().unwrap().meta_get("gateway.enabled")?;
    if !matches!(mode.as_deref(), Some("tailnet" | "1")) {
        return Ok(());
    }
    let local = network.as_ref().map(|n| n.local);
    let mut current = d.gateway.network.lock().unwrap();
    let previous = if *current != network {
        std::mem::replace(&mut *current, network)
    } else {
        None
    };
    drop(current);
    if let Some(previous) = previous {
        let latest = d.gateway.network.lock().unwrap();
        end_sessions(
            d,
            |s| {
                s.addr.parse::<IpAddr>().is_ok_and(|ip| {
                    previous.admits(previous.local.into(), ip)
                        && !latest
                            .as_ref()
                            .is_some_and(|n| n.admits(previous.local.into(), ip))
                })
            },
            "disconnected",
        );
    }
    if mode.as_deref() != Some("tailnet") {
        return Ok(());
    }
    let listening = d
        .gateway
        .listening
        .lock()
        .unwrap()
        .as_ref()
        .map(|l| l.route);
    let wanted = local.map(Route::Tailnet);
    if listening != wanted {
        if listening.is_some() {
            stop_listening(d, "disconnected")?;
        }
        if let Some(route) = wanted {
            if let Err(error) = open_listener(d, route, open) {
                if !d.gateway.bind_failed.swap(true, Ordering::Relaxed) {
                    crate::log(&format!(
                        "gateway: could not open Tailnet listener: {error:#}"
                    ));
                    d.emit(
                        None,
                        None,
                        "gateway_state",
                        "gateway",
                        "exact",
                        json!({"state":"port_unavailable"}),
                    )?;
                }
                return Ok(());
            }
        }
    }
    let was_failed = d.gateway.bind_failed.swap(false, Ordering::Relaxed);
    if (listening.is_some() && wanted.is_none()) || (was_failed && wanted.is_none()) {
        d.emit(
            None,
            None,
            "gateway_state",
            "gateway",
            "exact",
            json!({"state":"waiting_for_tailscale"}),
        )?;
    }
    Ok(())
}

// Pin incoming traffic to the tunnel interface which actually owns Tailscale's
// reported address. Binding a destination address alone permits weak-host routing.
#[cfg(target_os = "macos")]
pub(super) fn pin(socket: &tokio::net::TcpSocket, local: Ipv4Addr) -> std::io::Result<()> {
    use std::os::fd::AsRawFd;
    let mut interfaces = std::ptr::null_mut();
    let mut index = 0;
    // getifaddrs owns the linked list until freeifaddrs; test the family before casting.
    unsafe {
        if libc::getifaddrs(&mut interfaces) != 0 {
            return Err(std::io::Error::last_os_error());
        }
        let mut cursor = interfaces;
        while let Some(ifa) = cursor.as_ref() {
            if !ifa.ifa_addr.is_null()
                && !ifa.ifa_name.is_null()
                && ifa.ifa_flags & libc::IFF_UP as u32 != 0
                && ifa.ifa_flags & libc::IFF_POINTOPOINT as u32 != 0
                && (*ifa.ifa_addr).sa_family as i32 == libc::AF_INET
            {
                let addr = &*ifa.ifa_addr.cast::<libc::sockaddr_in>();
                if addr.sin_addr.s_addr.to_ne_bytes() == local.octets() {
                    index = libc::if_nametoindex(ifa.ifa_name);
                    break;
                }
            }
            cursor = ifa.ifa_next;
        }
        libc::freeifaddrs(interfaces);
        if index == 0 {
            return Err(std::io::ErrorKind::AddrNotAvailable.into());
        }
        if libc::setsockopt(
            socket.as_raw_fd(),
            libc::IPPROTO_IP,
            libc::IP_BOUND_IF,
            (&index as *const libc::c_uint).cast(),
            std::mem::size_of_val(&index) as libc::socklen_t,
        ) != 0
        {
            return Err(std::io::Error::last_os_error());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_running_tailnet_node_addresses_are_admitted() {
        let mut status = json!({"BackendState":"Running","Self":{"TailscaleIPs":["fd7a::1","100.64.0.1"]},
            "Peer":{"key":{"TailscaleIPs":["100.64.0.2","10.0.0.10"],"AllowedIPs":["100.64.0.0/10"]}}});
        let parse = |status: &Value| Network::parse(status.to_string().as_bytes());
        let net = parse(&status).unwrap();
        let ip = |s: &str| s.parse().unwrap();
        assert!(net.admits(ip("100.64.0.1"), ip("100.64.0.2")));
        for peer in [
            "100.64.0.1",
            "100.64.0.3",
            "10.0.0.10",
            "203.0.113.1",
            "127.0.0.1",
        ] {
            assert!(!net.admits(ip("100.64.0.1"), ip(peer)));
        }
        assert!(!net.admits(ip("192.168.1.8"), ip("100.64.0.2")));
        status["Peer"]["key"]["Expired"] = json!(true);
        assert!(!parse(&status)
            .unwrap()
            .admits(ip("100.64.0.1"), ip("100.64.0.2")));
        status["BackendState"] = json!("Stopped");
        assert!(parse(&status).is_none());
        status["BackendState"] = json!("Running");
        status["Self"]["TailscaleIPs"] = json!(["192.168.1.1"]);
        assert!(parse(&status).is_none());
        assert!(Network::parse(b"{}").is_none());
    }
}
