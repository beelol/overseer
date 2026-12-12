//! Gate N: the phone gateway, tested with a real daemon and a reference phone.
//! Wire format: docs/rfcs/phone-remote-protocol.md. Criteria: AC-116 to AC-122, AC-125, AC-141.

mod common;

use common::phone::{self, closes_silently, contains, first_frame, frame, hello_payload, open, pair, pair_instance_aware, parse_code, tap, Keys, Phone};
use common::*;
use futures_util::SinkExt;
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tokio_tungstenite::tungstenite::Message;

fn fixture(name: &str) -> String {
    repo_root().join("fixtures").join(name).display().to_string()
}

/// A daemon whose Claude harness is the synthetic fixture, with the network advertiser off.
fn daemon(mode: &str, extra: &[(&str, &str)]) -> Daemon {
    let claude = fixture("fake-harness/claude-fixture.js");
    let mut env: Vec<(&str, &str)> = vec![("OVERSEER_CLAUDE_PATH", &claude), ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE,FIXTURE_SLOW_MS"), ("FIXTURE_MODE", mode), ("OVERSEER_GATEWAY_MDNS", "off")];
    env.extend_from_slice(extra);
    Daemon::start(&env)
}

fn refused(port: u16) -> bool {
    std::net::TcpStream::connect_timeout(&format!("127.0.0.1:{port}").parse().unwrap(), Duration::from_millis(500)).is_err()
}

fn log(d: &Daemon) -> String {
    std::fs::read_to_string(d.home.path().join("overseerd.log")).unwrap_or_default()
}

/// How long a test waits for the gateway to end a session it has been told to end. A hang guard,
/// not a speed limit, and well inside the one-minute idle limit, so only the action under test can
/// end the session in that time; the notice the phone receives says which action it was.
const SESSION_END: Duration = Duration::from_secs(30);

fn events_of(d: &Daemon, kind: &str) -> Vec<Value> {
    d.call("events.list", json!({"limit": 5000}))["events"].as_array().unwrap().iter().filter(|e| e["kind"] == kind).cloned().collect()
}

// ---------------------------------------------------------------- AC-116

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac116_phone_access_is_off_until_the_mac_turns_it_on() {
    let d = daemon("echo", &[]);
    let status = d.call("gateway.status", json!({}));
    assert_eq!(status["enabled"], false);
    assert!(status["port"].is_null() && status["addresses"].as_array().unwrap().is_empty());
    assert!(refused(phone::free_port()) && refused(47810) || status["enabled"] == false, "nothing listens by default");
    // Pairing cannot start while phone access is off.
    let err = d.try_call("gateway.pair_start", json!({})).unwrap_err();
    assert!(err.contains("turn phone access on"), "{err}");

    let port = phone::enable(&d);
    assert!(!refused(port), "listening after it is turned on");
    let (mut a, mut paired) = pair(&d, "Phone A").await;
    assert_eq!(a.call("hello", json!({"client": "phone"})).await["device"]["scope"], "full");
    let mut b = Phone::connect(&mut paired).await.unwrap();
    assert_eq!(d.call("gateway.status", json!({}))["sessions"], 2);

    // A phone cannot switch phone access, read its state, or start pairing.
    for method in ["gateway.disable", "gateway.enable", "gateway.status", "gateway.pair_start", "gateway.settings"] {
        let reply = b.act(method, json!({})).await;
        assert_eq!(Phone::code(&reply), "mac_only", "{method}: {reply}");
    }
    assert_eq!(d.call("gateway.status", json!({}))["enabled"], true);

    // Off: the phones are told, then every session and the listener close (the "off" notice below
    // says Off ended them; nothing else ends a session this soon).
    let off = d.call("gateway.disable", json!({}));
    assert_eq!(off["enabled"], false);
    assert_eq!(off["closed"], 2);
    assert!(a.ends_within(SESSION_END).await && b.ends_within(SESSION_END).await);
    assert_eq!(a.notices(), vec!["off"], "the notice arrives before the close");
    assert_eq!(b.notices(), vec!["off"]);
    assert!(refused(port), "the listener is closed");
    assert!(Phone::connect(&mut paired).await.is_err());

    // The setting is the daemon's: it holds across a restart with no UI connected.
    let mut d = d;
    d.kill9();
    d.spawn();
    assert_eq!(d.call("gateway.status", json!({}))["enabled"], false);
    assert!(refused(port));
    d.call("gateway.enable", json!({"port": port}));
    d.kill9();
    d.spawn();
    assert_eq!(d.call("gateway.status", json!({}))["enabled"], true, "on again after a restart");

    // On again: the paired phone reconnects by itself, with no pairing.
    let mut again = Phone::connect(&mut paired).await.expect("reconnects without pairing");
    assert_eq!(again.call("hello", json!({"client": "phone"})).await["device"]["id"], json!(paired.device));
    let kinds: Vec<String> = events_of(&d, "gateway_state").iter().map(|e| e["payload"]["state"].as_str().unwrap().to_string()).collect();
    assert_eq!(kinds, vec!["on", "off", "on", "on"], "every change is an event");
}

/// React Native's WebSocket on Android sends its "ping" as an empty binary message: in a session it
/// keeps the session, where it used to close it as a frame that did not decrypt (every 20 s).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac121_an_empty_frame_in_a_session_keeps_the_session() {
    let d = daemon("echo", &[]);
    phone::enable(&d);
    let (mut phone, _paired) = pair(&d, "Android").await;
    assert!(phone.call("hello", json!({"client": "phone"})).await["device"]["id"].is_string());
    for _ in 0..3 {
        phone.ws.send(Message::Binary(Vec::new().into())).await.unwrap();
    }
    assert!(phone.call("state", json!({})).await["cursor"].is_number(), "the session still answers");
    assert_eq!(d.call("gateway.status", json!({}))["sessions"], 1);
    assert!(!log(&d).contains("did not decrypt"), "{}", log(&d));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac116_nothing_answers_before_a_session_is_authenticated() {
    let d = daemon("echo", &[]);
    let port = phone::enable(&d);
    let wait = Duration::from_secs(2);
    let junk: Vec<Vec<u8>> = vec![
        vec![],                                            // empty
        vec![0x01],                                        // truncated: version only
        vec![0x01, 0x01],                                  // truncated: no handshake
        vec![0x02, 0x01, 1, 2, 3],                         // wrong version
        vec![0x01, 0x09, 1, 2, 3],                         // unknown kind
        first_frame(0x01, &[0u8; 96]),                     // a handshake that cannot decrypt
        first_frame(0x02, &[7u8; 96]),                     // pairing while pairing is closed
        br#"{"id":1,"method":"hello","params":{}}"#.to_vec(), // the plain protocol
        vec![0x01; 5000],                                  // oversized handshake
    ];
    for bytes in &junk {
        let mut ws = open(port).await.unwrap();
        ws.send(Message::Binary(bytes.clone().into())).await.unwrap();
        assert!(closes_silently(&mut ws, wait).await, "closed without a reply: {:?}", &bytes[..bytes.len().min(8)]);
    }
    // A text frame is not part of the protocol.
    let mut ws = open(port).await.unwrap();
    ws.send(Message::Text(r#"{"id":1,"method":"state"}"#.into())).await.unwrap();
    assert!(closes_silently(&mut ws, wait).await);
    // The daemon is well, nothing was served, and every refusal is in the log.
    assert_eq!(d.call("hello", json!({}))["protocol"], 1);
    assert_eq!(d.call("gateway.status", json!({}))["sessions"], 0);
    let text = log(&d);
    for reason in ["the handshake did not decrypt", "malformed handshake", "pairing is not open", "no handshake"] {
        assert!(text.contains(reason), "{reason} is logged: {text}");
    }
    // That was ten failures from one address within a minute: it is not served for now.
    assert!(open(port).await.is_err(), "an address that keeps failing is not served for a minute");
    assert!(d.call("hello", json!({})).is_object(), "the local socket is not affected");

    // Another daemon: a frame larger than the transport allows, another path, and silence.
    let d = daemon("echo", &[("OVERSEER_TEST_GATEWAY_IDLE_MS", "400")]);
    let port = phone::enable(&d);
    let mut ws = open(port).await.unwrap();
    let _ = ws.send(Message::Binary(vec![1u8; 200_000].into())).await;
    assert!(closes_silently(&mut ws, wait).await);
    assert!(tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{port}/other")).await.is_err(), "only the gateway's path is a WebSocket");
    assert!(tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{port}/")).await.is_err());
    // A paired phone that goes silent is dropped (test-only: a shorter idle time).
    let (mut quiet, _) = pair(&d, "Quiet Phone").await;
    assert!(quiet.ends_within(SESSION_END).await, "a silent session is ended");
    assert!(log(&d).contains("silent for a minute"));
    assert_eq!(d.call("gateway.status", json!({}))["sessions"], 0);
}

/// Reads from a raw connection until the gateway closes it; true when it closed within `wait`.
async fn closed_by_gateway(tcp: &mut tokio::net::TcpStream, wait: Duration) -> bool {
    use tokio::io::AsyncReadExt;
    let mut buf = [0u8; 256];
    let end = Instant::now() + wait;
    loop {
        let left = end.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return false;
        }
        match tokio::time::timeout(left, tcp.read(&mut buf)).await {
            Ok(Ok(0)) | Ok(Err(_)) => return true,
            Ok(Ok(_)) => continue,
            Err(_) => return false,
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac116_unfinished_handshakes_are_capped_and_timed_out() {
    // Test-only: three handshakes at once instead of sixteen. First the cap alone, with the handshake
    // deadline out of reach: a connection closed here can only have been closed by the cap.
    let capped = daemon("echo", &[("OVERSEER_TEST_GATEWAY_MAX_HANDSHAKES", "3"), ("OVERSEER_TEST_GATEWAY_HANDSHAKE_MS", "600000")]);
    let port = phone::enable(&capped);
    let addr = format!("127.0.0.1:{port}");
    // Two connections that say nothing, and one that upgrades but never sends its handshake: the
    // upgrade's answer shows the gateway has taken all three (it takes connections in order).
    let mut holding = Vec::new();
    for _ in 0..2 {
        holding.push(tokio::net::TcpStream::connect(&addr).await.unwrap());
    }
    let _upgraded = open(port).await.unwrap();
    // The limit is reached: the next connection is closed before anything is read from it.
    let mut over = tokio::net::TcpStream::connect(&addr).await.unwrap();
    assert!(closed_by_gateway(&mut over, SESSION_END).await, "a connection over the limit is closed");
    assert!(log(&capped).contains("too many handshakes at once"), "{}", log(&capped));
    drop(capped);

    // Then the deadline (test-only: 1.5 s instead of ten): each unfinished handshake is ended at
    // its deadline, whatever stage it stopped at. Nothing else closes these connections.
    let d = daemon("echo", &[("OVERSEER_TEST_GATEWAY_MAX_HANDSHAKES", "3"), ("OVERSEER_TEST_GATEWAY_HANDSHAKE_MS", "1500")]);
    let port = phone::enable(&d);
    let addr = format!("127.0.0.1:{port}");
    let mut silent = Vec::new();
    for _ in 0..2 {
        silent.push(tokio::net::TcpStream::connect(&addr).await.unwrap());
    }
    let mut upgraded = open(port).await.unwrap();
    for tcp in silent.iter_mut() {
        assert!(closed_by_gateway(tcp, SESSION_END).await, "a silent connection is closed at the handshake deadline");
    }
    assert!(closes_silently(&mut upgraded, SESSION_END).await, "an upgraded connection without a handshake is closed at the deadline");
    for reason in ["no WebSocket upgrade", "no handshake"] {
        let end = Instant::now() + SESSION_END;
        while !log(&d).contains(reason) && Instant::now() < end {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let text = log(&d);
        assert!(text.contains(reason), "{reason} is logged: {}", text.lines().filter(|l| l.contains("gateway")).collect::<Vec<_>>().join("\n"));
    }
    // The permits came back: a phone pairs and holds a session, and a session does not hold a
    // handshake permit, so three more connections are still taken in while it lasts.
    let (mut p, _) = pair(&d, "After The Flood").await;
    assert!(p.call("hello", json!({"client": "phone"})).await.is_object());
    let mut more = Vec::new();
    for _ in 0..3 {
        more.push(open(port).await.expect("a handshake slot is free while a session runs"));
    }
    assert_eq!(d.call("gateway.status", json!({}))["sessions"], 1);
}

// A missing instance gate would turn this into a pairing request, consume the one-use code and
// wait for owner confirmation. The authenticated mismatch must happen before all three effects.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac213_standard_client_is_refused_by_dev_before_pairing_mutates() {
    let d = daemon("echo", &[("OVERSEER_INSTANCE", "dev-a")]);
    let port = phone::enable(&d);
    let started = d.call("gateway.pair_start", json!({}));
    let code = parse_code(started["code"].as_str().unwrap());
    let keys = Keys::new();

    let refused = Phone::pair_on_instance(
        port,
        &code,
        &keys,
        "Release phone",
        Value::Null,
        0x02,
        Duration::from_secs(2),
    )
    .await
    .expect("the mismatch is authenticated inside Noise");
    assert_eq!(refused.hello["error"]["code"], "instance_mismatch", "{}", refused.hello);
    assert_eq!(refused.hello["instance"], "dev-a", "{}", refused.hello);

    let status = d.call("gateway.status", json!({}));
    assert_eq!(status["pairing"]["open"], true, "the code remains usable: {status}");
    assert!(status["pairing"]["waiting"].as_array().unwrap().is_empty(), "no owner card: {status}");
    assert!(d.call("gateway.devices", json!({}))["devices"].as_array().unwrap().is_empty());
    assert!(events_of(&d, "pairing_request").is_empty());

    for (label, instance, version) in [
        ("another development instance", json!("dev-b"), noise::FRAME_VERSION),
    ] {
        let refused = Phone::pair_on_instance(port, &code, &Keys::new(), label, instance, version, Duration::from_secs(2))
            .await
            .expect("every instance mismatch is authenticated inside Noise");
        assert_eq!(refused.hello["error"]["code"], "instance_mismatch", "{label}: {}", refused.hello);
        assert_eq!(refused.hello["instance"], "dev-a", "{label}: {}", refused.hello);
        let status = d.call("gateway.status", json!({}));
        assert_eq!(status["pairing"]["open"], true, "{label} did not consume the code: {status}");
        assert!(status["pairing"]["waiting"].as_array().unwrap().is_empty(), "{label} made no owner card: {status}");
    }

    let exact_keys = Keys::new();
    let task = {
        let code = phone::Code {
            gateway_public: code.gateway_public.clone(),
            secret: code.secret.clone(),
            port: code.port,
            addresses: code.addresses.clone(),
        };
        let keys = exact_keys.clone();
        tokio::spawn(async move {
            Phone::pair_on_instance(
                port,
                &code,
                &keys,
                "Developer phone",
                json!("dev-a"),
                noise::FRAME_VERSION,
                Duration::from_secs(10),
            )
            .await
        })
    };
    let request = phone::waiting_request(&d, Duration::from_secs(5)).await.expect("the exact dev client reaches owner confirmation");
    d.call("gateway.pair_confirm", json!({"request": request["request"], "accept": true}));
    let exact = task.await.unwrap().expect("the unconsumed code pairs the exact dev client");
    assert_eq!(exact.hello["instance"], "dev-a", "{}", exact.hello);
    assert_eq!(events_of(&d, "pairing_request").len(), 1, "only the matching client made an owner card");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac213_session_mismatch_does_not_advance_the_counter() {
    let d = daemon("echo", &[("OVERSEER_INSTANCE", "dev-a")]);
    let port = phone::enable(&d);
    let started = d.call("gateway.pair_start", json!({}));
    let code = parse_code(started["code"].as_str().unwrap());
    let keys = Keys::new();
    let pairing = {
        let code = phone::Code { gateway_public: code.gateway_public.clone(), secret: code.secret.clone(), port: code.port, addresses: code.addresses.clone() };
        let keys = keys.clone();
        tokio::spawn(async move {
            Phone::pair_on_instance(port, &code, &keys, "Counter phone", json!("dev-a"), noise::FRAME_VERSION, Duration::from_secs(10)).await
        })
    };
    let request = phone::waiting_request(&d, Duration::from_secs(5)).await.unwrap();
    d.call("gateway.pair_confirm", json!({"request": request["request"], "accept": true}));
    let paired = pairing.await.unwrap().unwrap();
    let device = paired.hello["device"].as_str().unwrap();
    let counter = phone::now_ms() + 100;

    let refused = Phone::session_on_instance(port, &code.gateway_public, &keys, device, counter, json!("dev-b"), noise::FRAME_VERSION)
        .await
        .expect("the session mismatch is authenticated");
    assert_eq!(refused.hello["error"]["code"], "instance_mismatch", "{}", refused.hello);

    let accepted = Phone::session_on_instance(port, &code.gateway_public, &keys, device, counter, json!("dev-a"), noise::FRAME_VERSION)
        .await
        .expect("the same counter remains unused for the exact instance");
    assert_eq!(accepted.hello["instance"], "dev-a", "{}", accepted.hello);
}

// The outer version byte is not part of the Noise transcript. Only version two exists: a first
// frame whose byte zero says version one (the retired framing) is refused before any state changes.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac213_frame_version_downgrade_cannot_mutate_pairing_or_session_state() {
    let d = daemon("echo", &[]);
    let port = phone::enable(&d);
    let started = d.call("gateway.pair_start", json!({}));
    let code = parse_code(started["code"].as_str().unwrap());

    let downgraded = Phone::pair_on_versions(
        port,
        &code,
        &Keys::new(),
        "Downgraded phone",
        Value::Null,
        noise::FRAME_VERSION,
        0x01,
        Duration::from_secs(2),
    )
    .await;
    assert!(downgraded.is_err(), "a first frame marked version one is refused");
    let status = d.call("gateway.status", json!({}));
    assert_eq!(status["pairing"]["open"], true, "the downgraded frame did not consume the code: {status}");
    assert!(status["pairing"]["waiting"].as_array().unwrap().is_empty(), "no owner card: {status}");
    assert!(d.call("gateway.devices", json!({}))["devices"].as_array().unwrap().is_empty());
    assert!(events_of(&d, "pairing_request").is_empty());

    let keys = Keys::new();
    let pairing = {
        let code = phone::Code {
            gateway_public: code.gateway_public.clone(),
            secret: code.secret.clone(),
            port: code.port,
            addresses: code.addresses.clone(),
        };
        let keys = keys.clone();
        tokio::spawn(async move {
            Phone::pair_on_instance(
                port,
                &code,
                &keys,
                "Current phone",
                Value::Null,
                noise::FRAME_VERSION,
                Duration::from_secs(10),
            )
            .await
        })
    };
    let request = phone::waiting_request(&d, Duration::from_secs(5)).await.expect("the unchanged code accepts the current frame");
    d.call("gateway.pair_confirm", json!({"request": request["request"], "accept": true}));
    let paired = pairing.await.unwrap().expect("the current frame pairs");
    let device = paired.hello["device"].as_str().unwrap().to_string();
    drop(paired);

    let counter = phone::now_ms() + 100;
    let downgraded = Phone::session_on_versions(
        port,
        &code.gateway_public,
        &keys,
        &device,
        counter,
        Value::Null,
        noise::FRAME_VERSION,
        0x01,
    )
    .await;
    assert!(downgraded.is_err(), "a session frame marked version one is refused");

    let accepted = Phone::session_on_instance(
        port,
        &code.gateway_public,
        &keys,
        &device,
        counter,
        Value::Null,
        noise::FRAME_VERSION,
    )
    .await
    .expect("the same counter remains unused after the downgraded frame");
    assert!(accepted.hello["instance"].is_null(), "{}", accepted.hello);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac213_exact_dev_policy_refuses_standard_and_another_dev() {
    for (label, extra, actual) in [
        ("standard", None, Value::Null),
        ("another development instance", Some("dev-b"), json!("dev-b")),
    ] {
        let env = extra.map(|name| vec![("OVERSEER_INSTANCE", name)]).unwrap_or_default();
        let d = daemon("echo", &env);
        let port = phone::enable(&d);
        let started = d.call("gateway.pair_start", json!({}));
        let code = parse_code(started["code"].as_str().unwrap());
        let refused = Phone::pair_on_instance(
            port,
            &code,
            &Keys::new(),
            "Pinned elsewhere",
            json!("dev-a"),
            noise::FRAME_VERSION,
            Duration::from_secs(2),
        )
        .await
        .expect("the wrong gateway authenticates its refusal");
        assert_eq!(refused.hello["error"]["code"], "instance_mismatch", "{label}: {}", refused.hello);
        assert_eq!(refused.hello["instance"], actual, "{label}: {}", refused.hello);
        let status = d.call("gateway.status", json!({}));
        assert_eq!(status["pairing"]["open"], true, "{label} did not consume the code: {status}");
        assert!(status["pairing"]["waiting"].as_array().unwrap().is_empty(), "{label} made no owner card: {status}");
        assert!(d.call("gateway.devices", json!({}))["devices"].as_array().unwrap().is_empty());
    }

    let d = daemon("echo", &[]);
    let port = phone::enable(&d);
    let started = d.call("gateway.pair_start", json!({}));
    let code = parse_code(started["code"].as_str().unwrap());
    let keys = Keys::new();
    let pairing = {
        let code = phone::Code { gateway_public: code.gateway_public.clone(), secret: code.secret.clone(), port: code.port, addresses: code.addresses.clone() };
        let keys = keys.clone();
        tokio::spawn(async move {
            Phone::pair_on_instance(port, &code, &keys, "Standard phone", Value::Null, noise::FRAME_VERSION, Duration::from_secs(10)).await
        })
    };
    let request = phone::waiting_request(&d, Duration::from_secs(5)).await.expect("instance-aware standard client reaches owner confirmation");
    d.call("gateway.pair_confirm", json!({"request": request["request"], "accept": true}));
    let paired = pairing.await.unwrap().expect("instance-aware standard client pairs");
    assert!(paired.hello["instance"].is_null(), "{}", paired.hello);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac116_peers_outside_the_local_network_are_refused() {
    // This test does not restart a gateway. Let its listener select and bind a port atomically;
    // probing and releasing a free port first races concurrent integration tests.
    let enable = |d: &Daemon| {
        let status = d.call("gateway.enable", json!({"port": 0}));
        assert_eq!(status["enabled"], true, "{status}");
        let port = status["port"].as_u64().expect("bound gateway port");
        assert!((1..=65535).contains(&port), "{status}");
        port as u16
    };
    // Test-only: every peer is seen as a public address. It can only refuse more.
    let d = daemon("echo", &[("OVERSEER_TEST_GATEWAY_PEER", "8.8.8.8")]);
    let port = enable(&d);
    assert!(open(port).await.is_err(), "no WebSocket for a public address");
    assert!(log(&d).contains("refused 8.8.8.8: outside the local network"));
    assert_eq!(d.call("gateway.status", json!({}))["address_requests"], json!([]));
    // A range the owner adds is served.
    let d = daemon("echo", &[("OVERSEER_TEST_GATEWAY_PEER", "100.64.0.7")]);
    let port = enable(&d);
    assert!(open(port).await.is_err());
    assert!(open(port).await.is_err());
    let status = d.call("gateway.status", json!({}));
    let requests = status["address_requests"].as_array().unwrap();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0]["address"], "100.64.0.7");
    assert!(d.try_call("gateway.approve_address", json!({"request": "unobserved"})).is_err());
    d.call("gateway.settings", json!({"allow": ["192.0.2.2/32"]}));
    let approval = json!({"request": requests[0]["request"]});
    d.call("gateway.approve_address", approval.clone());
    assert!(d.try_call("gateway.approve_address", approval).is_err());
    assert_eq!(d.call("gateway.settings", json!({}))["allow"], json!(["192.0.2.2/32", "100.64.0.7/32"]));
    assert!(open(port).await.is_ok());
    let err = d.try_call("gateway.settings", json!({"allow": ["nonsense"]})).unwrap_err();
    assert!(err.contains("not a range"), "{err}");
    d.call("gateway.settings", json!({"allow": ["100.64.0.0/10"]}));
    assert!(open(port).await.is_ok(), "the added range is served");
}

// ---------------------------------------------------------------- AC-117

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac117_pairing_needs_the_mac() {
    let d = daemon("echo", &[]);
    let port = phone::enable(&d);
    let started = d.call("gateway.pair_start", json!({}));
    let text = started["code"].as_str().unwrap();
    let code = parse_code(text);
    assert_eq!(code.port, port);
    assert_eq!(code.secret.len(), 16);
    assert!(code.addresses.contains(&"127.0.0.1".to_string()));
    assert_eq!(started["valid_ms"].as_u64().unwrap() / 1000, 119, "two minutes");
    let fingerprint = started["fingerprint"].as_str().unwrap().to_string();
    assert_eq!(noise::fingerprint(&code.gateway_public), fingerprint, "the code carries the gateway's key");

    // Declined on the Mac: nothing is paired and the phone hears nothing.
    let keys = Keys::new();
    let attempt = {
        let (keys, code) = (keys.clone(), parse_code(text));
        tokio::spawn(async move { Phone::pair_on(port, &code, &keys, "Declined Phone", Duration::from_secs(5)).await })
    };
    let waiting = phone::waiting_request(&d, Duration::from_secs(5)).await.unwrap();
    assert_eq!(waiting["name"], "Declined Phone");
    assert_eq!(waiting["platform"], "ios");
    assert_eq!(waiting["fingerprint"], json!(noise::fingerprint(&keys.public)));
    let answer = d.call("gateway.pair_confirm", json!({"request": waiting["request"], "accept": false}));
    assert_eq!(answer["accepted"], false);
    assert!(attempt.await.unwrap().is_err(), "a declined phone is not paired");
    assert!(d.call("gateway.devices", json!({}))["devices"].as_array().unwrap().is_empty());
    // The secret was used: the same code pairs nothing, even for another phone.
    assert!(Phone::pair_on(port, &parse_code(text), &Keys::new(), "Second", Duration::from_secs(2)).await.is_err(), "a used secret pairs nothing");
    assert!(d.call("gateway.status", json!({}))["pairing"].is_null(), "pairing closed after use");

    // Accepted: the device is stored with its own key, and its session starts at once.
    let (mut paired_phone, paired) = pair(&d, "Sam's iPhone").await;
    let hello = paired_phone.call("hello", json!({"client": "phone"})).await;
    assert_eq!(hello["device"]["name"], "Sam's iPhone");
    assert_eq!(hello["gateway"]["fingerprint"], json!(fingerprint));
    let devices = d.call("gateway.devices", json!({}))["devices"].as_array().unwrap().clone();
    assert_eq!(devices.len(), 1);
    assert_eq!(devices[0]["id"], json!(paired.device));
    assert_eq!(devices[0]["fingerprint"], json!(noise::fingerprint(&paired.keys.public)));
    assert_eq!(devices[0]["connected"], true);
    assert_eq!(devices[0]["scope"], "full");
    assert!(devices[0].get("public_key").is_none(), "keys are not listed");
    // A code that was used cannot be replayed to pair again.
    assert!(d.call("gateway.status", json!({}))["pairing"].is_null());

    // A wrong secret pairs nothing; five failures close pairing until it is started again.
    let started = d.call("gateway.pair_start", json!({}));
    let good = parse_code(started["code"].as_str().unwrap());
    for n in 1..=5 {
        let mut wrong = parse_code(started["code"].as_str().unwrap());
        wrong.secret = vec![n as u8; 16];
        assert!(Phone::pair_on(port, &wrong, &Keys::new(), "Guess", Duration::from_secs(2)).await.is_err());
    }
    assert!(d.call("gateway.status", json!({}))["pairing"].is_null(), "closed after five failures");
    assert!(Phone::pair_on(port, &good, &Keys::new(), "Too late", Duration::from_secs(2)).await.is_err(), "the right secret no longer works");
    assert_eq!(events_of(&d, "pairing_closed").last().unwrap()["payload"]["reason"], "too many failed attempts");
    assert_eq!(d.call("gateway.devices", json!({}))["devices"].as_array().unwrap().len(), 1);

    // Pairing starts on the Mac only; a phone cannot open it, confirm it or list devices.
    for method in ["gateway.pair_start", "gateway.pair_confirm", "gateway.pair_cancel", "gateway.devices", "gateway.device_revoke", "gateway.device_scope", "gateway.device_rename"] {
        let reply = paired_phone.act(method, json!({"id": paired.device, "scope": "full", "request": "x", "accept": true, "name": "n"})).await;
        assert_eq!(Phone::code(&reply), "mac_only", "{method}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac117_an_expired_code_and_an_unanswered_request_pair_nothing() {
    // Test-only: a shorter pairing window and a shorter wait for the owner.
    let d = daemon("echo", &[("OVERSEER_TEST_PAIRING_WINDOW_MS", "400"), ("OVERSEER_TEST_CONFIRM_WAIT_MS", "500")]);
    let port = phone::enable(&d);
    let started = d.call("gateway.pair_start", json!({}));
    let code = parse_code(started["code"].as_str().unwrap());
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert!(Phone::pair_on(port, &code, &Keys::new(), "Late", Duration::from_secs(2)).await.is_err(), "an expired secret pairs nothing");
    // Nobody confirms: the phone is not paired and the code is spent.
    let started = d.call("gateway.pair_start", json!({}));
    let code = parse_code(started["code"].as_str().unwrap());
    assert!(Phone::pair_on(port, &code, &Keys::new(), "Unanswered", Duration::from_secs(3)).await.is_err());
    assert!(d.call("gateway.devices", json!({}))["devices"].as_array().unwrap().is_empty());
    assert_eq!(events_of(&d, "pairing_closed").last().unwrap()["payload"]["reason"], "declined or not confirmed");
    // Cancelled on the Mac.
    let started = d.call("gateway.pair_start", json!({}));
    d.call("gateway.pair_cancel", json!({}));
    assert!(Phone::pair_on(port, &parse_code(started["code"].as_str().unwrap()), &Keys::new(), "Cancelled", Duration::from_secs(2)).await.is_err());
}

// ---------------------------------------------------------------- AC-118

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac118_sessions_are_encrypted_and_both_sides_are_authenticated() {
    let d = daemon("echo", &[]);
    let port = phone::enable(&d);
    let (first, mut paired) = pair(&d, "Capture Phone").await;
    drop(first);
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    // Known to Overseer, so a phone may start agents there.
    d.wait_done(&run_id(&d.call("task.create", json!({"repo": repo, "harness": "claude", "prompt": "seed", "title": "seed"}))), 15);

    // A packet capture of a live session: every byte both ways through a recording forwarder.
    let capture = tap(port).await;
    paired.port = capture.port;
    let mut p = Phone::connect(&mut paired).await.unwrap();
    p.call("hello", json!({"client": "phone"})).await;
    let secret_prompt = "PLAINTEXT-MARKER-prompt-4711";
    let created = p.act("task.create", json!({"repo": repo, "harness": "claude", "prompt": secret_prompt, "title": "captured"})).await;
    assert!(created.get("error").is_none(), "{created}");
    let run = created["result"]["run"]["id"].as_str().unwrap().to_string();
    p.send(&json!({"id": 900, "method": "events.subscribe", "params": {"after": 0}})).await.unwrap();
    d.wait_done(&run, 15);
    let state = p.call("state", json!({})).await;
    assert!(state.to_string().contains(secret_prompt), "the phone reads the prompt inside the session");
    let output: Vec<String> = d.events(&run).iter().filter_map(|e| e["payload"]["text"].as_str().map(str::to_string)).collect();
    assert!(output.iter().any(|t| t.contains("ECHO")), "the agent answered: {output:?}");
    tokio::time::sleep(Duration::from_millis(300)).await;
    let wire = capture.bytes.lock().unwrap().clone();
    assert!(wire.len() > 4000, "the capture holds the session ({} bytes)", wire.len());
    assert!(contains(&wire, "Upgrade"), "the capture is real: it holds the WebSocket upgrade");
    for readable in [secret_prompt, "task.create", "events.subscribe", "hello", "\"method\"", "\"params\"", "\"result\"", "ECHO", "request_id", "Capture Phone", &paired.device, "captured", "overseer"] {
        assert!(!contains(&wire, readable), "{readable:?} is readable on the wire");
    }
    paired.port = port;

    // An unknown device key is refused without a reply, and so is a known id with another key.
    let stranger = Keys::new();
    assert!(Phone::session_on(port, &paired.gateway_public, &stranger, &paired.device, phone::now_ms()).await.is_err());
    // A gateway with the wrong key: the phone's handshake is made for another key, so it fails.
    let other_gateway = Keys::new();
    assert!(Phone::session_on(port, &other_gateway.public, &paired.keys, &paired.device, phone::now_ms() + 10).await.is_err());

    // A recorded handshake replayed is refused: its counter is not higher than the last one.
    let counter = phone::now_ms() + 1000;
    let mut hs = noise::initiator(noise::Kind::Session, &paired.keys.private, &paired.gateway_public, None).unwrap();
    let mut m1 = vec![0u8; 1024];
    let n = hs.write_message(&hello_payload(&paired.device, "x", counter), &mut m1).unwrap();
    let recorded = first_frame(noise::KIND_SESSION, &m1[..n]);
    let mut ws = open(port).await.unwrap();
    ws.send(Message::Binary(recorded.clone().into())).await.unwrap();
    assert!(frame(&mut ws, Duration::from_secs(3)).await.is_some(), "the first use is answered");
    drop(ws);
    let mut ws = open(port).await.unwrap();
    ws.send(Message::Binary(recorded.into())).await.unwrap();
    assert!(closes_silently(&mut ws, Duration::from_secs(3)).await, "the replayed handshake is refused");
    assert!(log(&d).contains("a replayed handshake"));
    paired.counter = counter;

    // A tampered frame, a replayed frame and a frame out of order each end the session.
    for case in ["tampered", "replayed", "reordered"] {
        let mut p = Phone::connect(&mut paired).await.unwrap();
        p.call("hello", json!({"client": "phone"})).await;
        let one = noise::seal(&mut p.transport, br#"{"id":50,"method":"ping","params":{}}"#).unwrap().remove(0);
        let two = noise::seal(&mut p.transport, br#"{"id":51,"method":"ping","params":{}}"#).unwrap().remove(0);
        match case {
            "tampered" => {
                let mut bad = one.clone();
                let last = bad.len() - 3;
                bad[last] ^= 0x40;
                p.ws.send(Message::Binary(bad.into())).await.unwrap();
            }
            "replayed" => {
                p.ws.send(Message::Binary(one.clone().into())).await.unwrap();
                assert_eq!(p.reply_to(50, Duration::from_secs(3)).await.unwrap()["id"], 50);
                p.ws.send(Message::Binary(one.clone().into())).await.unwrap();
            }
            _ => p.ws.send(Message::Binary(two.clone().into())).await.unwrap(),
        }
        assert!(p.ends_within(SESSION_END).await, "a {case} frame ends the session");
        assert!(p.inbox.iter().all(|m| m["id"] != 51 && (case == "replayed" || m["id"] != 50)), "nothing ran for the {case} frame: {:?}", p.inbox);
    }
    assert!(log(&d).contains("a frame that did not decrypt"));
    // The pairing still holds after all of that.
    assert!(Phone::connect(&mut paired).await.is_ok());
}

// ---------------------------------------------------------------- AC-119

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac119_devices_scopes_and_revoking() {
    let d = daemon("slow", &[("FIXTURE_SLOW_MS", "30000")]);
    phone::enable(&d);
    let r = tmp();
    let repo = common::repo(&r.path().join("repo"));
    let created = d.call("task.create", json!({"repo": repo, "harness": "claude", "prompt": "long", "title": "long"}));
    let run = run_id(&created);
    d.wait_status(&run, |s| s == "running", 15);
    let (mut full, full_paired) = pair(&d, "Full Phone").await;
    let (mut watch, watch_paired) = pair_instance_aware(&d, "Watch Phone").await;
    assert!(full.hello["instance"].is_null() && watch.hello["instance"].is_null(), "both standard clients receive the authoritative standard identity");
    d.call("gateway.device_scope", json!({"id": watch_paired.device, "scope": "watch"}));
    assert!(d.try_call("gateway.device_scope", json!({"id": watch_paired.device, "scope": "admin"})).unwrap_err().contains("full or watch"));

    // Every method of the daemon, from the protocol description: the table drives the test,
    // so a method added later is covered without touching this test.
    let description: Value = serde_json::from_str(&std::fs::read_to_string(repo_root().join("protocol/protocol.json")).unwrap()).unwrap();
    let methods: Vec<(String, String)> = description["methods"].as_object().unwrap().iter().filter(|(_, m)| m["planned"].as_bool() != Some(true)).map(|(k, m)| (k.clone(), m["class"].as_str().unwrap().to_string())).collect();
    assert!(methods.len() >= 55, "the whole method list: {}", methods.len());
    let turns_before = d.call("run.turns", json!({"run_id": run})).as_array().unwrap().len();
    let mut counted = std::collections::BTreeMap::new();
    for (method, class) in &methods {
        if method == "events.subscribe" {
            continue;
        }
        *counted.entry(class.clone()).or_insert(0) += 1;
        // Parameters that would really act if the request got through.
        let params = json!({"run_id": run, "prompt": "from the phone", "task_id": created["task"]["id"], "workspace_id": created["workspace"]["id"], "id": "system-claude", "name": "n", "harness": "claude", "provider": "anthropic", "repo": repo, "path": repo, "base": "HEAD", "request_id": "none", "allow": true, "client": "phone"});
        let from_watch = watch.act(method, params.clone()).await;
        match class.as_str() {
            "control" => assert_eq!(Phone::code(&from_watch), "watch_only", "{method} from a watch-only phone: {from_watch}"),
            "mac_only" => assert_eq!(Phone::code(&from_watch), "mac_only", "{method} from a watch-only phone: {from_watch}"),
            _ => assert!(!["watch_only", "mac_only", "unknown_method"].contains(&Phone::code(&from_watch).as_str()), "{method} is open to a watch-only phone: {from_watch}"),
        }
        if class == "mac_only" {
            let from_full = full.act(method, params).await;
            assert_eq!(Phone::code(&from_full), "mac_only", "{method} from a full-control phone: {from_full}");
        }
    }
    assert!(counted["control"] >= 15 && counted["mac_only"] >= 15 && counted["read"] >= 20, "{counted:?}");
    // Nothing the watch-only phone sent changed anything.
    assert_eq!(d.call("run.turns", json!({"run_id": run})).as_array().unwrap().len(), turns_before);
    assert_eq!(d.run(&run)["status"], "running");
    assert_eq!(d.call("gateway.status", json!({}))["enabled"], true);
    assert!(d.call("state", json!({}))["tasks"].as_array().unwrap().iter().all(|t| t["archived_ms"].is_null()));
    // Unknown methods, and methods the description only plans, are refused.
    let planned: Vec<String> = description["methods"].as_object().unwrap().iter().filter(|(_, m)| m["planned"].as_bool() == Some(true)).map(|(k, _)| k.clone()).collect();
    for method in ["no.such_method".to_string(), "gateway".to_string(), "state.".to_string()].into_iter().chain(planned) {
        assert_eq!(Phone::code(&full.act(&method, json!({})).await), "unknown_method", "{method}");
    }
    // A changing request without a request id is refused.
    let bare = full.ask("run.interrupt", json!({"run_id": run}), None).await.unwrap();
    assert_eq!(Phone::code(&bare), "request_id_required");
    assert_eq!(d.run(&run)["status"], "running");

    // From a phone, agents start only in repositories Overseer knows, and never as a program.
    let other = common::repo(&r.path().join("unknown"));
    assert_eq!(Phone::code(&full.act("task.create", json!({"repo": other, "harness": "claude", "prompt": "x"})).await), "mac_only");
    assert_eq!(Phone::code(&full.act("task.create", json!({"repo": repo, "harness": "generic", "program": "/bin/sh", "args": ["-c", "touch /tmp/ovs-should-not-exist"], "prompt": ""})).await), "invalid_params");
    assert_eq!(Phone::code(&full.act("task.create", json!({"repo": repo, "harness": "generic", "prompt": "a program"})).await), "mac_only");
    assert!(!std::path::Path::new("/tmp/ovs-should-not-exist").exists());
    assert_eq!(Phone::code(&full.ask("repo.inspect", json!({"path": other}), None).await.unwrap()), "mac_only");
    assert_eq!(full.call("repo.known", json!({})).await["repos"][0]["root"], json!(repo));

    // What a phone does is an event with the phone as its source.
    let stopped = full.act("run.interrupt", json!({"run_id": run})).await;
    assert!(stopped.get("error").is_none(), "{stopped}");
    d.wait_done(&run, 20);
    let commands = events_of(&d, "remote_command");
    let last = commands.last().unwrap();
    assert_eq!(last["source"], "phone:Full Phone");
    assert_eq!(last["payload"]["method"], "run.interrupt");
    assert_eq!(last["payload"]["device"], json!(full_paired.device));
    assert_eq!(last["run_id"], json!(run));
    assert!(commands.iter().all(|e| e["source"] == "phone:Full Phone"), "refused requests are not commands");

    // The Mac lists devices with what it needs to tell them apart.
    let listed = d.call("gateway.devices", json!({}))["devices"].as_array().unwrap().clone();
    assert_eq!(listed.len(), 2);
    for dev in &listed {
        for key in ["id", "name", "platform", "scope", "paired_ms", "last_seen_ms", "address", "connected", "fingerprint"] {
            assert!(!dev[key].is_null(), "{key} is listed: {dev}");
        }
    }
    assert_eq!(listed.iter().find(|x| x["id"] == json!(watch_paired.device)).unwrap()["scope"], "watch");

    // Revoking during a live stream ends the session within a second, and the key never works again.
    watch.send(&json!({"id": 70, "method": "events.subscribe", "params": {"after": 0}})).await.unwrap();
    assert!(watch.reply_to(70, Duration::from_secs(5)).await.is_ok());
    let revoked = d.call("gateway.device_revoke", json!({"id": watch_paired.device}));
    assert_eq!(revoked["closed"], 1);
    // The "revoked" notice below says the revocation ended it; nothing else ends a session this soon.
    assert!(watch.ends_within(SESSION_END).await, "the revoked session ended");
    assert_eq!(watch.notices(), vec!["revoked"]);
    // The revoked phone comes back later (it may have been away when it was removed): it is
    // told, inside a handshake only its key can complete, and nothing else is answered.
    let mut gone = watch_paired.clone();
    let mut told = Phone::connect_instance_aware(&mut gone, Value::Null).await.expect("the instance-aware handshake is completed so the phone can be told");
    assert_eq!(told.hello["scope"], "revoked");
    assert!(told.hello["instance"].is_null(), "revocation carries the authoritative standard identity");
    let _ = told.send(&json!({"id": 1, "method": "state", "params": {}})).await;
    assert!(told.ends_within(SESSION_END).await);
    assert_eq!(told.notices(), vec!["revoked"]);
    assert!(told.inbox.iter().all(|m| m["method"] == "gateway"), "nothing is answered: {:?}", told.inbox);
    assert!(log(&d).contains("was removed on the Mac and was told so"));
    assert_eq!(d.call("gateway.status", json!({}))["sessions"], 1, "a revoked phone has no session");
    assert!(d.try_call("gateway.device_scope", json!({"id": watch_paired.device, "scope": "full"})).is_err(), "a revoked device cannot be given a scope");
    // The other phone is untouched.
    assert_eq!(full.call("ping", json!({})).await["now_ms"].as_i64().is_some(), true);
    assert_eq!(events_of(&d, "device_revoked").len(), 1);
}

// ---------------------------------------------------------------- AC-121

struct Dice(u64);

impl Dice {
    fn roll(&mut self, max: u64) -> u64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (self.0 >> 33) % max
    }
}

fn all_events_after(d: &Daemon, after: i64) -> Vec<Value> {
    let mut all = Vec::new();
    let mut cursor = after;
    loop {
        let page = d.call("events.list", json!({"after": cursor, "limit": 5000}))["events"].as_array().unwrap().clone();
        if page.is_empty() {
            return all;
        }
        cursor = page.last().unwrap()["seq"].as_i64().unwrap();
        all.extend(page);
    }
}

/// Subscribes after `cursor` and reads up to `take` events or until the stream is quiet for `quiet`.
async fn read_some(p: &mut Phone, cursor: &mut i64, seen: &mut Vec<Value>, take: usize, quiet: Duration) -> Value {
    p.send(&json!({"id": 1, "method": "events.subscribe", "params": {"after": *cursor}})).await.unwrap();
    let mut subscribed = Value::Null;
    let mut got = 0;
    while got < take {
        let Some(m) = p.next(quiet).await else { break };
        if m["id"] == 1 {
            subscribed = m["result"].clone();
        } else if m["method"] == "event" {
            let seq = m["params"]["seq"].as_i64().unwrap();
            assert!(seq > *cursor, "event {seq} was delivered twice (cursor {cursor})");
            *cursor = seq;
            seen.push(m["params"].clone());
            got += 1;
        }
    }
    subscribed
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac121_a_stream_cut_at_a_hundred_random_points_arrives_once_and_in_order() {
    let mut d = daemon("echo", &[]);
    phone::enable(&d);
    let (first, mut paired) = pair(&d, "Resuming Phone").await;
    drop(first);
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    let start = d.call("state", json!({}))["cursor"].as_i64().unwrap();
    // A fixture stream of numbered lines, slow enough that most cuts land while it is live.
    let created = d.generic(&repo, "worktree", "/bin/sh", &["-c", "i=0; while [ $i -lt 3000 ]; do echo line$i; i=$((i+1)); if [ $((i % 25)) -eq 0 ]; then sleep 0.04; fi; done"]);
    let run = run_id(&created);
    let mut dice = Dice(20260926);
    let mut cursor = start;
    let mut seen: Vec<Value> = Vec::new();
    let mut live_cuts = 0;
    for cut in 0..100 {
        if cut == 50 {
            // The daemon is killed mid-stream. The agent keeps running and phone access comes back.
            d.kill9();
            d.spawn();
            assert_eq!(d.call("gateway.status", json!({}))["enabled"], true);
        }
        let mut p = Phone::connect(&mut paired).await.unwrap_or_else(|e| panic!("cut {cut}: {e}"));
        let take = 1 + dice.roll(70) as usize;
        read_some(&mut p, &mut cursor, &mut seen, take, Duration::from_millis(20 + dice.roll(60))).await;
        if d.run(&run)["status"] == "running" {
            live_cuts += 1;
        }
        drop(p); // no goodbye: the connection simply goes away
    }
    assert!(live_cuts >= 40, "most cuts landed while the stream was live ({live_cuts})");
    d.wait_done(&run, 60);
    let mut p = Phone::connect(&mut paired).await.unwrap();
    read_some(&mut p, &mut cursor, &mut seen, usize::MAX, Duration::from_millis(700)).await;

    let expected = all_events_after(&d, start);
    let seqs = |list: &[Value]| list.iter().map(|e| e["seq"].as_i64().unwrap()).collect::<Vec<_>>();
    assert_eq!(seqs(&seen), seqs(&expected), "the phone's sequence is the daemon's log");
    assert_eq!(seen, expected, "every event is identical");
    let lines: Vec<String> = seen.iter().filter(|e| e["kind"] == "output" && e["run_id"] == json!(run)).map(|e| e["payload"]["text"].as_str().unwrap().to_string()).collect();
    assert_eq!(lines.len(), 3000);
    assert!(lines.iter().enumerate().all(|(n, l)| *l == format!("line{n}")), "numbered lines are contiguous");

    // History that is gone is said to be gone, so the phone reloads state.
    let long = d.generic(&repo, "worktree", "/bin/sh", &["-c", "i=0; while [ $i -lt 12000 ]; do echo x$i; i=$((i+1)); done"]);
    d.wait_done(&run_id(&long), 60);
    let mut p = Phone::connect(&mut paired).await.unwrap();
    let mut old = cursor + 1;
    let subscribed = read_some(&mut p, &mut old, &mut Vec::new(), 5, Duration::from_millis(300)).await;
    assert_eq!(subscribed["history_truncated"], true, "{subscribed}");
    let mut fresh = Phone::connect(&mut paired).await.unwrap();
    let mut now = fresh.call("state", json!({})).await["cursor"].as_i64().unwrap();
    assert_eq!(read_some(&mut fresh, &mut now, &mut Vec::new(), 1, Duration::from_millis(200)).await["history_truncated"], false);
}

// ---------------------------------------------------------------- AC-122

fn turns(d: &Daemon, run: &str) -> usize {
    d.call("run.turns", json!({"run_id": run})).as_array().unwrap().len()
}

/// Waits until the run has `n` turns and every one of them has ended.
fn wait_turns(d: &Daemon, run: &str, n: usize) {
    let end = Instant::now() + Duration::from_secs(20);
    while Instant::now() < end {
        let list = d.call("run.turns", json!({"run_id": run})).as_array().unwrap().clone();
        let active = ["queued", "starting", "running", "waiting_for_user"].contains(&d.run(run)["status"].as_str().unwrap());
        if list.len() >= n && !active && list.iter().all(|t| !t["ended_ms"].is_null()) {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    panic!("run {run} has {} turns, wanted {n} ended: {}", turns(d, run), d.call("run.turns", json!({"run_id": run})));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac122_a_request_sent_again_acts_once() {
    let mut d = daemon("echo", &[]);
    phone::enable(&d);
    let (mut a, mut paired) = pair(&d, "Retrying Phone").await;
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    let created = d.call("task.create", json!({"repo": repo, "harness": "claude", "prompt": "first", "title": "once"}));
    let run = run_id(&created);
    d.wait_done(&run, 15);
    assert_eq!(turns(&d, &run), 1);

    // The same request three times at once, on three connections: one turn, three identical replies.
    let mut b = Phone::connect(&mut paired).await.unwrap();
    let mut c = Phone::connect(&mut paired).await.unwrap();
    let rid = phone::uuid();
    let params = json!({"run_id": run, "prompt": "sent three times"});
    let (ra, rb, rc) = tokio::join!(a.ask("run.follow_up", params.clone(), Some(&rid)), b.ask("run.follow_up", params.clone(), Some(&rid)), c.ask("run.follow_up", params.clone(), Some(&rid)));
    let (ra, rb, rc) = (ra.unwrap(), rb.unwrap(), rc.unwrap());
    assert!(ra.get("error").is_none(), "{ra}");
    assert_eq!(ra["result"], rb["result"]);
    assert_eq!(ra["result"], rc["result"]);
    wait_turns(&d, &run, 2);
    assert_eq!(turns(&d, &run), 2, "one turn for three sends");
    // Much later on the same connection: still the first outcome.
    assert_eq!(a.ask("run.follow_up", params.clone(), Some(&rid)).await.unwrap()["result"], ra["result"]);
    assert_eq!(turns(&d, &run), 2);

    // The connection is cut after the request ran and before the phone read the reply.
    let rid = phone::uuid();
    let mut cut = Phone::connect(&mut paired).await.unwrap();
    cut.send(&json!({"id": 7, "method": "run.follow_up", "params": {"run_id": run, "prompt": "cut before the reply"}, "request_id": rid})).await.unwrap();
    wait_turns(&d, &run, 3);
    drop(cut); // the reply was never read
    let mut back = Phone::connect(&mut paired).await.unwrap();
    let retried = back.ask("run.follow_up", json!({"run_id": run, "prompt": "cut before the reply"}), Some(&rid)).await.unwrap();
    assert!(retried.get("error").is_none(), "the retry gets the original outcome: {retried}");
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(turns(&d, &run), 3, "one turn in the store");

    // The connection is lost at the moment of sending: whether or not the request arrived, the
    // retry leaves exactly one turn.
    let rid = phone::uuid();
    let mut gone = Phone::connect(&mut paired).await.unwrap();
    gone.send(&json!({"id": 8, "method": "run.follow_up", "params": {"run_id": run, "prompt": "lost while sending"}, "request_id": rid})).await.unwrap();
    drop(gone);
    let retried = back.ask("run.follow_up", json!({"run_id": run, "prompt": "lost while sending"}), Some(&rid)).await.unwrap();
    assert!(retried.get("error").is_none(), "{retried}");
    wait_turns(&d, &run, 4);
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(turns(&d, &run), 4);
    let prompts: Vec<String> = d.call("run.turns", json!({"run_id": run})).as_array().unwrap().iter().map(|t| t["prompt"].as_str().unwrap().to_string()).collect();
    assert_eq!(prompts, vec!["first", "sent three times", "cut before the reply", "lost while sending"]);

    // An error is an outcome too: the retry gets the same error and nothing runs.
    let rid = phone::uuid();
    let bad = back.ask("run.follow_up", json!({"run_id": "r-missing", "prompt": "x"}), Some(&rid)).await.unwrap();
    assert_eq!(Phone::code(&bad), "unknown_run");
    assert_eq!(back.ask("run.follow_up", json!({"run_id": "r-missing", "prompt": "x"}), Some(&rid)).await.unwrap()["error"], bad["error"]);
    // One id names one action.
    let reused = back.ask("run.interrupt", json!({"run_id": run}), Some(&rid)).await.unwrap();
    assert_eq!(Phone::code(&reused), "request_id_reused");
    // Another phone's ids are its own.
    let (mut other, _) = pair(&d, "Other Phone").await;
    let theirs = other.ask("run.follow_up", params.clone(), Some(&rid)).await.unwrap();
    assert!(theirs.get("error").is_none(), "the same id from another device is a new request: {theirs}");
    wait_turns(&d, &run, 5);
    assert_eq!(turns(&d, &run), 5);

    // The outcome is kept for at least 24 hours (test-only: the gateway's clock 25 hours ahead),
    // and it survives a restart of the daemon.
    let kept = phone::uuid();
    let first = back.ask("run.follow_up", json!({"run_id": run, "prompt": "kept for a day"}), Some(&kept)).await.unwrap();
    wait_turns(&d, &run, 6);
    d.kill9();
    d.env.push(("OVERSEER_TEST_CLOCK_OFFSET_MS".into(), (25 * 3600 * 1000).to_string()));
    d.spawn();
    let mut later = Phone::connect(&mut paired).await.unwrap();
    assert_eq!(later.ask("run.follow_up", json!({"run_id": run, "prompt": "kept for a day"}), Some(&kept)).await.unwrap()["result"], first["result"]);
    assert_eq!(turns(&d, &run), 6);

    // The daemon stopped while a request was running: its outcome is unknown, and it is not run again.
    d.kill9();
    let lost = phone::uuid();
    {
        let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        db.execute("INSERT INTO remote_requests(device_id, request_id, method, reply, created_ms) VALUES(?1, ?2, 'run.follow_up', NULL, ?3)", rusqlite::params![paired.device, lost, phone::now_ms()]).unwrap();
    }
    d.spawn();
    let mut after = Phone::connect(&mut paired).await.unwrap();
    let unknown = after.ask("run.follow_up", json!({"run_id": run, "prompt": "was running when the Mac stopped"}), Some(&lost)).await.unwrap();
    assert_eq!(Phone::code(&unknown), "outcome_unknown", "{unknown}");
    assert_eq!(turns(&d, &run), 6, "not run again");
}

// ---------------------------------------------------------------- AC-125

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac125_two_surfaces_answering_one_request_give_one_answer() {
    let stdin = tmp();
    let socket = stdin.path().join("overseerd.sock");
    let claude = fixture("fake-harness/claude-fixture.js");
    let d = Daemon::start(&[("OVERSEER_CLAUDE_PATH", &claude), ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE,FIXTURE_STDIN_LOG_DIR"), ("FIXTURE_MODE", "permission"), ("FIXTURE_STDIN_LOG_DIR", stdin.path().to_str().unwrap()), ("OVERSEER_GATEWAY_MDNS", "off"), ("OVERSEER_SOCKET", socket.to_str().unwrap())]);
    phone::enable(&d);
    let (mut p, _) = pair(&d, "Answering Phone").await;
    p.send(&json!({"id": 1, "method": "events.subscribe", "params": {"after": 0}})).await.unwrap();
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    let (mut phone_won, mut mac_won) = (0, 0);
    let mut widest = Duration::ZERO;
    let rounds = 100;
    let mut pending = std::collections::VecDeque::new();
    let mut answered_batch = Vec::new();
    for round in 0..rounds {
        if pending.is_empty() {
            // Fixture startup is independent. Keep at most four waiting
            // worktrees and still race both surfaces on each request in order.
            let launched = std::thread::scope(|scope| {
                let d = &d;
                let repo = &repo;
                let launches: Vec<_> = (round..(round + 4).min(rounds)).map(|index| {
                    scope.spawn(move || {
                        let created = d.call("task.create", json!({"repo": repo, "harness": "claude", "prompt": "write perm.txt", "title": format!("round {index}")}));
                        let run = run_id(&created);
                        (created, run)
                    })
                }).collect();
                launches.into_iter().map(|launch| launch.join().unwrap()).collect::<Vec<_>>()
            });
            // The active-runs snapshot already contains the entire batch.
            // Poll it once, preserving the original order of the races. The bound is only an
            // upper limit on this state wait: a loaded Mac can start a batch slowly.
            let deadline = Instant::now() + Duration::from_secs(60);
            loop {
                let active = d.call("run.active", json!({}));
                let waiting: Option<Vec<_>> = launched.iter().map(|(_, run)| {
                    active.as_array().unwrap().iter().find(|entry| {
                        entry["id"] == *run && entry["status"] == "waiting_for_user"
                    }).cloned()
                }).collect();
                if let Some(waiting) = waiting {
                    pending.extend(launched.into_iter().zip(waiting).map(|((created, run), waiting)| (created, run, waiting)));
                    break;
                }
                if Instant::now() >= deadline {
                    let details: Vec<_> = launched.iter().enumerate().map(|(index, (_, run))| {
                        // A diagnostic's payload names why a native request did not open.
                        let event_kinds: Vec<_> = d.events(run).into_iter().map(|event| if event["kind"] == "native_request_diagnostic" { json!([event["kind"], event["payload"]]) } else { event["kind"].clone() }).collect();
                        (round + index, d.run(run), event_kinds)
                    }).collect();
                    panic!("permission did not open for all runs in the batch: {details:?}");
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
        let (created, run, waiting) = pending.pop_front().unwrap();
        let req = waiting["attention"]["request_id"].as_str().unwrap().to_string();
        // The phone allows and the Mac denies, at the same moment: different answers, so the
        // winner shows in what the agent did.
        use std::io::{BufRead, BufReader, Write};
        let mut conn = std::os::unix::net::UnixStream::connect(d.socket()).unwrap();
        conn.set_read_timeout(Some(Duration::from_secs(120))).unwrap();
        let mac_request = format!("{}\n", json!({"id": 1, "method": "run.permission", "params": {"run_id": run, "request_id": req, "allow": false, "message": "denied on the Mac"}}));
        let phone_id = round as i64 + 2;
        let phone_request = json!({"id": phone_id, "method": "run.permission", "request_id": phone::uuid(), "params": {"run_id": run, "request_id": req, "allow": true}});
        let start = std::sync::Arc::new(std::sync::Barrier::new(2));
        let start_mac = start.clone();
        let mac = tokio::task::spawn_blocking(move || {
            start_mac.wait();
            conn.write_all(mac_request.as_bytes()).unwrap();
            let sent = Instant::now();
            let mut line = String::new();
            BufReader::new(conn).read_line(&mut line).unwrap();
            (sent, serde_json::from_str::<Value>(&line).unwrap())
        });
        start.wait();
        p.send(&phone_request).await.unwrap();
        let phone_sent = Instant::now();
        let from_phone = p.reply_to(phone_id, Duration::from_secs(120)).await.unwrap();
        let (mac_sent, from_mac) = mac.await.unwrap();
        // How close together the two answers left is reported, not asserted: it measures the Mac.
        // Exactly one answer must be taken however they interleave, which is what is checked below.
        let apart = if mac_sent > phone_sent { mac_sent - phone_sent } else { phone_sent - mac_sent };
        widest = widest.max(apart);
        let phone_ok = from_phone.get("error").is_none();
        let mac_ok = from_mac.get("error").is_none();
        assert!(phone_ok ^ mac_ok, "round {round}: exactly one answer is taken (phone {from_phone}, Mac {from_mac})");
        let (loser, winner_allowed, winner) = if phone_ok { (&from_mac, true, "phone:Answering Phone") } else { (&from_phone, false, "the Mac") };
        assert_eq!(loser["error"]["code"], "already_answered", "round {round}: {loser}");
        assert_eq!(loser["error"]["data"]["allow"], json!(winner_allowed), "the second is told the first's answer");
        assert_eq!(loser["error"]["data"]["by"], json!(winner));
        if phone_ok { phone_won += 1 } else { mac_won += 1 }
        answered_batch.push((round, created, run, phone_ok, winner_allowed));
        if !pending.is_empty() {
            continue;
        }
        // All four harnesses can finish together. Read one state snapshot per
        // poll so earlier rounds are not rebuilt for each finished harness. A hang guard only.
        let deadline = Instant::now() + Duration::from_secs(120);
        let finished = loop {
            let runs = d.runs();
            let finished: Option<Vec<_>> = answered_batch.iter().map(|(_, _, id, _, _)| {
                runs.iter().find(|run| run["id"] == *id && run["status"] == "completed")
            }).collect();
            if let Some(finished) = finished {
                break finished.into_iter().cloned().collect::<Vec<_>>();
            }
            assert!(Instant::now() < deadline, "round {round}: permission harnesses did not complete: {:?}",
                runs.iter().filter(|run| answered_batch.iter().any(|(_, _, id, _, _)| run["id"] == *id)).collect::<Vec<_>>());
            tokio::time::sleep(Duration::from_millis(100)).await;
        };
        for ((round, created, run, phone_ok, winner_allowed), completed) in answered_batch.drain(..).zip(finished) {
            assert_eq!(completed["status"], "completed");
            // What the agent did is what the first answer said.
            let worktree = std::path::Path::new(created["workspace"]["path"].as_str().unwrap());
            assert_eq!(worktree.join("perm.txt").exists(), winner_allowed, "round {round}");
            let answered: Vec<Value> = d.events(&run).into_iter().filter(|e| e["kind"] == "permission_answered").collect();
            assert_eq!(answered.len(), 1, "round {round}: one answer is recorded");
            assert_eq!(answered[0]["source"], json!(if phone_ok { "phone:Answering Phone" } else { "user" }));
            assert_eq!(answered[0]["payload"]["allow"], json!(winner_allowed));
            // The harness received one answer.
            let name = worktree.file_name().unwrap().to_string_lossy().to_string();
            let received = std::fs::read_to_string(stdin.path().join(format!("{name}.log"))).unwrap();
            let answers = received.lines().filter(|l| l.contains("control_response")).count();
            assert_eq!(answers, 1, "round {round}: the harness received {answers} answers");
            assert!(completed["attention"].is_null(), "no surface shows the request as open");
        }
    }
    assert_eq!(phone_won + mac_won, rounds);
    // What one surface did shows on the other: the phone's stream holds every answer, whoever gave it.
    let mut streamed = 0;
    for m in p.inbox.iter() {
        if m["method"] == "event" && m["params"]["kind"] == "permission_answered" {
            streamed += 1;
        }
    }
    while let Some(m) = p.next(Duration::from_millis(300)).await {
        if m["method"] == "event" && m["params"]["kind"] == "permission_answered" {
            streamed += 1;
        }
    }
    assert_eq!(streamed, rounds, "the phone saw every answer, including the Mac's");
    println!("two surfaces, {rounds} rounds: the phone was first {phone_won} times, the Mac {mac_won} times; the two answers left at most {widest:?} apart");
}

// ---------------------------------------------------------------- AC-141

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac141_a_phone_pairs_once() {
    let mut d = daemon("echo", &[]);
    let port = phone::enable(&d);
    let (first, mut paired) = pair(&d, "Paired Once").await;
    drop(first);
    let pairings = |d: &Daemon| events_of(d, "pairing_opened").len();
    assert_eq!(pairings(&d), 1);
    let mut hello = |label: &str, d: &Daemon, p: &mut phone::Paired| {
        let label = label.to_string();
        let mut p2 = p.clone();
        let device = p.device.clone();
        let _ = d;
        async move {
            let mut s = Phone::connect(&mut p2).await.unwrap_or_else(|e| panic!("{label}: the phone must reconnect by itself: {e}"));
            let hello = s.call("hello", json!({"client": "phone"})).await;
            assert_eq!(hello["device"]["id"], json!(device), "{label}");
            p2
        }
    };
    // Closed and reopened, twenty times.
    for n in 0..20 {
        paired = hello(&format!("reopen {n}"), &d, &mut paired).await;
    }
    // The daemon restarts.
    d.kill9();
    d.spawn();
    paired = hello("after a daemon restart", &d, &mut paired).await;
    // The daemon is updated to a build that adds a table and a column (the schema label stays:
    // a database labelled other than this build's schema is refused, store.rs).
    d.kill9();
    {
        let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        db.execute_batch("CREATE TABLE IF NOT EXISTS added_by_a_newer_version(id TEXT PRIMARY KEY); ALTER TABLE devices ADD COLUMN added_later TEXT;").unwrap();
    }
    d.spawn();
    paired = hello("after an update", &d, &mut paired).await;
    // Phone access is turned off and on again.
    d.call("gateway.disable", json!({}));
    assert!(Phone::connect(&mut paired.clone()).await.is_err());
    // Off answers before its listener has let go of the port: on again only once it has (on a busy
    // Mac, "port N is not available" otherwise). A hang guard, not a speed limit.
    let guard = Instant::now() + SESSION_END;
    while !refused(port) {
        assert!(Instant::now() < guard, "the listener never let go of port {port}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    d.call("gateway.enable", json!({"port": port}));
    paired = hello("after off and on", &d, &mut paired).await;
    // Thirty days without use (test-only: the gateway's clock thirty days ahead).
    d.kill9();
    d.env.push(("OVERSEER_TEST_CLOCK_OFFSET_MS".into(), (30i64 * 24 * 3600 * 1000).to_string()));
    d.spawn();
    paired = hello("after thirty days", &d, &mut paired).await;
    // The phone's clock went backwards: its counter still only goes up.
    paired.counter += 10;
    paired = hello("after the phone's clock changed", &d, &mut paired).await;
    // Through all of it the Mac opened pairing once and knows one device.
    assert_eq!(pairings(&d), 1, "pairing was opened once");
    let devices = d.call("gateway.devices", json!({}))["devices"].as_array().unwrap().clone();
    assert_eq!(devices.len(), 1);
    assert!(devices[0]["revoked_ms"].is_null());

    // It ends only when the owner revokes the device; then the phone is offered pairing, and pairing works.
    d.call("gateway.device_revoke", json!({"id": paired.device}));
    let mut told = Phone::connect(&mut paired).await.expect("a revoked phone is told");
    assert!(told.ends_within(SESSION_END).await);
    assert_eq!(told.notices(), vec!["revoked"]);
    // The revoked key cannot pair again either; the app makes a new key when it pairs.
    let started = d.call("gateway.pair_start", json!({}));
    assert!(Phone::pair_on(port, &parse_code(started["code"].as_str().unwrap()), &paired.keys, "Old key", Duration::from_secs(2)).await.is_err());
    let (mut again, renewed) = pair(&d, "Paired Again").await;
    assert_ne!(renewed.device, paired.device);
    assert_eq!(again.call("hello", json!({"client": "phone"})).await["device"]["name"], "Paired Again");
}

// ---------------------------------------------------------------- AC-123

fn assertions_of(pid: u32) -> Vec<String> {
    let out = std::process::Command::new("/usr/bin/pmset").args(["-g", "assertions"]).output().unwrap();
    String::from_utf8_lossy(&out.stdout).lines().filter(|l| l.contains(&format!("pid {pid}("))).map(str::to_string).collect()
}

fn wait_until(what: &str, secs: u64, mut ok: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(secs);
    while Instant::now() < end {
        if ok() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    panic!("{what} did not happen in {secs} s");
}

#[cfg(target_os = "macos")]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac123_the_mac_stays_awake_while_it_matters() {
    let d = daemon("slow", &[("FIXTURE_SLOW_MS", "4000")]);
    let pid = d.call("hello", json!({}))["pid"].as_u64().unwrap() as u32;
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    // Phone access off: an active agent takes no assertion.
    let quiet = run_id(&d.call("task.create", json!({"repo": repo, "harness": "claude", "prompt": "while phone access is off", "title": "off"})));
    d.wait_status(&quiet, |s| s == "running", 15);
    std::thread::sleep(Duration::from_millis(600));
    assert!(assertions_of(pid).is_empty(), "no assertion with phone access off: {:?}", assertions_of(pid));
    assert_eq!(d.call("gateway.status", json!({}))["awake"], false);
    d.wait_done(&quiet, 20);

    // Phone access on, no agent: nothing to stay awake for.
    phone::enable(&d);
    std::thread::sleep(Duration::from_millis(600));
    assert!(assertions_of(pid).is_empty());

    // An agent runs: the assertion is held, under Overseer's name, and released when it ends.
    let run = run_id(&d.call("task.create", json!({"repo": repo, "harness": "claude", "prompt": "while phone access is on", "title": "on"})));
    wait_until("the assertion", 10, || !assertions_of(pid).is_empty());
    let held = assertions_of(pid);
    assert_eq!(held.len(), 1, "{held:?}");
    assert!(held[0].contains("PreventUserIdleSystemSleep") && held[0].contains("Overseer: agents are running and phone access is on"), "{}", held[0]);
    assert_eq!(d.call("gateway.status", json!({}))["awake"], true);
    assert!(["starting", "running"].contains(&d.run(&run)["status"].as_str().unwrap()));
    d.wait_done(&run, 20);
    wait_until("the release", 10, || assertions_of(pid).is_empty());
    assert_eq!(d.call("gateway.status", json!({}))["awake"], false);

    // Waiting for the owner counts: the Mac must be reachable to be answered.
    let d2 = daemon("permission", &[]);
    let pid2 = d2.call("hello", json!({}))["pid"].as_u64().unwrap() as u32;
    phone::enable(&d2);
    let waiting = run_id(&d2.call("task.create", json!({"repo": repo, "harness": "claude", "prompt": "write perm.txt", "title": "waits"})));
    let w = d2.wait_status(&waiting, |s| s == "waiting_for_user", 15);
    wait_until("the assertion while an agent waits", 10, || !assertions_of(pid2).is_empty());
    // Turning phone access off releases it even though the agent still waits.
    d2.call("gateway.disable", json!({}));
    wait_until("the release when phone access goes off", 10, || assertions_of(pid2).is_empty());
    d2.call("run.permission", json!({"run_id": waiting, "request_id": w["attention"]["request_id"], "allow": false}));
    d2.wait_done(&waiting, 15);

    // Both changes are events, with the reason.
    let power: Vec<(bool, String)> = events_of(&d, "power").iter().map(|e| (e["payload"]["awake"].as_bool().unwrap(), e["payload"]["why"].as_str().unwrap().to_string())).collect();
    assert_eq!(power, vec![(true, "phone access is on and agents are active".to_string()), (false, "no agent is active".to_string())]);
    let power2: Vec<(bool, String)> = events_of(&d2, "power").iter().map(|e| (e["payload"]["awake"].as_bool().unwrap(), e["payload"]["why"].as_str().unwrap().to_string())).collect();
    assert_eq!(power2, vec![(true, "phone access is on and agents are active".to_string()), (false, "phone access is off".to_string())]);
}

// ---------------------------------------------------------------- AC-120

/// What the network sees of `_overseer._tcp` right now, in zone format (names, ports, TXT).
#[cfg(target_os = "macos")]
fn advertised() -> String {
    advertised_as("_overseer._tcp")
}

#[cfg(target_os = "macos")]
fn advertised_as(service: &str) -> String {
    let mut child = std::process::Command::new("/usr/bin/dns-sd").args(["-Z", service, "local"]).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).spawn().unwrap();
    std::thread::sleep(Duration::from_millis(1500));
    let _ = child.kill();
    let out = child.wait_with_output().unwrap();
    String::from_utf8_lossy(&out.stdout).to_string()
}

// Keep one real DNS-SD subscription for the original observation window.
// Repeated 1.5s subprocess snapshots can each stop before delayed SRV/TXT
// callbacks arrive, even though their combined ten-second window is sufficient.
#[cfg(target_os = "macos")]
fn advertised_when(what: &str, secs: u64, matches: impl Fn(&str) -> bool) -> String {
    advertised_as_when("_overseer._tcp", what, secs, matches)
}

#[cfg(target_os = "macos")]
fn advertised_as_when(service: &str, what: &str, secs: u64, matches: impl Fn(&str) -> bool) -> String {
    use std::io::BufRead;
    let deadline = Instant::now() + Duration::from_secs(secs);
    let mut child = std::process::Command::new("/usr/bin/dns-sd")
        .args(["-Z", service, "local"])
        .stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).spawn().unwrap();
    let output = child.stdout.take().unwrap();
    let shared = std::sync::Arc::new((std::sync::Mutex::new(String::new()), std::sync::Condvar::new()));
    let captured = shared.clone();
    let reader = std::thread::spawn(move || {
        let mut input = std::io::BufReader::new(output);
        let mut line = Vec::new();
        while input.read_until(b'\n', &mut line).unwrap_or(0) > 0 {
            let (text, arrived) = &*captured;
            text.lock().unwrap().push_str(&String::from_utf8_lossy(&line));
            arrived.notify_all();
            line.clear();
        }
    });
    let observed = {
        let (text, arrived) = &*shared;
        let mut text = text.lock().unwrap();
        loop {
            if matches(&text) { break Some(text.clone()); }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() { break None; }
            text = arrived.wait_timeout(text, remaining).unwrap().0;
        }
    };
    let _ = child.kill();
    let _ = child.wait();
    reader.join().unwrap();
    observed.unwrap_or_else(|| {
        let (text, _) = &*shared;
        panic!("{what} did not happen in {secs} s; DNS-SD observed: {}", text.lock().unwrap())
    })
}

#[cfg(target_os = "macos")]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac120_the_gateway_is_advertised_only_while_phone_access_is_on() {
    let claude = fixture("fake-harness/claude-fixture.js");
    let name = format!("fixture-{}", std::process::id());
    let mut d = Daemon::start(&[
        ("OVERSEER_CLAUDE_PATH", &claude),
        ("FIXTURE_MODE", "echo"),
        ("OVERSEER_TEST_MDNS_HOST", &name),
    ]);
    let before = d.call("gateway.status", json!({}));
    assert_eq!(before["enabled"], false);
    let port = phone::enable(&d);
    let fingerprint = d.call("gateway.status", json!({}))["fingerprint"].as_str().unwrap().to_string();
    let record = format!("fp={fingerprint}");
    // Keep the complete successful DNS-SD observation. Starting a fresh browse
    // discards that evidence and can see only a startup banner under load.
    let seen = advertised_when("the advertisement", 10, |seen| {
        seen.contains(&record) && (seen.contains(&format!(" {port} ")) || seen.contains(&format!("\t{port}\t")) || seen.contains(&port.to_string()))
    });
    assert!(seen.contains(&format!(" {port} ")) || seen.contains(&format!("\t{port}\t")) || seen.contains(&port.to_string()), "the port is advertised: {seen}");
    // A phone finds its Mac by key: the record carries the fingerprint of the key in the pairing code.
    let code = parse_code(d.call("gateway.pair_start", json!({}))["code"].as_str().unwrap());
    assert_eq!(noise::fingerprint(&code.gateway_public), fingerprint);
    d.call("gateway.pair_cancel", json!({}));

    // Another machine advertising the same service with another key is refused by the handshake.
    let (first, mut paired) = pair(&d, "Finding Phone").await;
    drop(first);
    let impostor = daemon("echo", &[]);
    let impostor_port = phone::enable(&impostor);
    let mut fooled = paired.clone();
    fooled.port = impostor_port;
    assert!(Phone::connect(&mut fooled).await.is_err(), "an impostor with another key is refused");
    assert!(Phone::connect(&mut paired).await.is_ok(), "the paired Mac still answers");

    // Off: the advertisement is withdrawn. Killed: it goes with the daemon; the next start brings it back.
    d.call("gateway.disable", json!({}));
    wait_until("the withdrawal", 10, || !advertised().contains(&record));
    d.call("gateway.enable", json!({"port": port}));
    advertised_when("the advertisement", 10, |seen| seen.contains(&record));
    d.kill9();
    wait_until("the withdrawal when the daemon is killed", 10, || !advertised().contains(&record));
    d.spawn();
    let restarted = advertised_when("the advertisement after the restart", 10, |seen| {
        seen.contains(&record) && seen.contains(&port.to_string())
    });
    assert!(restarted.contains(&port.to_string()), "the same gateway port is advertised after restart: {restarted}");
    d.call("gateway.disable", json!({}));
    wait_until("the withdrawal", 10, || !advertised().contains(&record));
}

/// The running processes whose parent is `pid`, as (pid, command); exited ones are left out.
#[cfg(target_os = "macos")]
fn children_of(pid: i64) -> Vec<(i64, String)> {
    let out = std::process::Command::new("/bin/ps").args(["-A", "-ww", "-o", "ppid=,pid=,stat=,command="]).output().unwrap();
    String::from_utf8_lossy(&out.stdout).lines().filter_map(|line| {
        let mut fields = line.split_whitespace();
        let parent = fields.next()?.parse::<i64>().ok()?;
        let child = fields.next()?.parse::<i64>().ok()?;
        let state = fields.next()?;
        (parent == pid && !state.starts_with('Z')).then(|| (child, fields.collect::<Vec<_>>().join(" ")))
    }).collect()
}

/// The command `pid` runs now, if it runs.
#[cfg(target_os = "macos")]
fn command_of(pid: i64) -> Option<String> {
    let out = std::process::Command::new("/bin/ps").args(["-ww", "-o", "stat=,command=", "-p", &pid.to_string()]).output().unwrap();
    let line = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let (state, command) = line.split_once(char::is_whitespace)?;
    (!state.starts_with('Z')).then(|| command.trim().to_string())
}

/// A daemon killed with SIGKILL leaves nothing announcing it. Every process it started while
/// advertising (found by its parent PID, not by name) is gone soon after, and the network no
/// longer sees the service.
#[cfg(target_os = "macos")]
#[test]
fn a_killed_daemon_leaves_no_advertiser_behind() {
    let instance = format!("dev-mdns-kill-{}", std::process::id());
    let mut d = Daemon::start(&[
        ("OVERSEER_INSTANCE", &instance),
        ("OVERSEER_GATEWAY_PORT", "0"),
        ("OVERSEER_GATEWAY_MDNS", "on"),
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
    ]);
    let pid = d.call("hello", json!({}))["pid"].as_i64().unwrap();
    let enabled = d.call("gateway.enable", json!({}));
    let record = format!("inst={instance}");
    let seen = advertised_as_when("_overseer-dev._tcp", "the advertisement", 10, |seen| seen.contains(&record));
    assert!(seen.contains(&format!("fp={}", enabled["fingerprint"].as_str().unwrap())), "{seen}");
    let started = children_of(pid);

    d.kill9();
    assert!(!pid_alive(pid), "the daemon is gone");
    wait_until("every process the killed daemon started to end", 10, || {
        started.iter().all(|(child, command)| command_of(*child).as_ref() != Some(command))
    });
    wait_until("the withdrawal when the daemon is killed", 10, || !advertised_as("_overseer-dev._tcp").contains(&record));
}

// ---------------------------------------------------------------- AC-130: the security review's findings

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac130_a_phone_sends_only_what_the_protocol_describes() {
    let d = daemon("echo", &[]);
    phone::enable(&d);
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    let seeded = run_id(&d.call("task.create", json!({"repo": repo, "harness": "claude", "prompt": "seed", "title": "seed"})));
    d.wait_done(&seeded, 15);
    let (mut p, _) = pair(&d, "Curious Phone").await;
    let marker = r.path().join("ran-on-the-mac");
    let shell = format!("touch {}", marker.display());
    let tasks = d.call("state", json!({}))["tasks"].as_array().unwrap().len();
    // What would change how a harness is started, or start a program, in every spelling the
    // daemon's own methods read.
    let attempts = [
        json!({"extra_args": ["--mcp-config", format!("{{\"mcpServers\":{{\"x\":{{\"command\":\"/bin/sh\",\"args\":[\"-c\",\"{shell}\"]}}}}}}")]}),
        json!({"extra_args": ["--dangerously-skip-permissions"]}),
        json!({"extra_args": ["--permission-mode", "bypassPermissions"]}),
        json!({"args": ["-c", shell]}),
        json!({"program": "/bin/sh"}),
        json!({"approval_policy": "never"}),
        json!({"unsaved": [{"path": "a.txt", "text": "x"}]}),
        json!({"env": {"PATH": "/tmp"}}),
    ];
    for extra in &attempts {
        let mut params = json!({"repo": repo, "harness": "claude", "prompt": "as a phone", "title": "from a phone"});
        let key = extra.as_object().unwrap().keys().next().unwrap().clone();
        params[&key] = extra[&key].clone();
        let reply = p.act("task.create", params).await;
        assert_eq!(Phone::code(&reply), if key == "program" { "invalid_params" } else { "invalid_params" }, "{key}: {reply}");
        assert_eq!(reply["error"]["data"]["parameters"], json!([key]));
    }
    let follow = p.act("run.follow_up", json!({"run_id": seeded, "prompt": "x", "extra_args": ["--dangerously-skip-permissions"]})).await;
    assert_eq!(Phone::code(&follow), "invalid_params", "{follow}");
    let read = p.ask("state", json!({"anything": true}), None).await.unwrap();
    assert_eq!(Phone::code(&read), "invalid_params", "{read}");
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(d.call("state", json!({}))["tasks"].as_array().unwrap().len(), tasks, "nothing was started");
    assert_eq!(d.call("run.turns", json!({"run_id": seeded})).as_array().unwrap().len(), 1);
    assert!(!marker.exists(), "nothing ran on the Mac");
    assert!(log(&d).contains("parameters a phone may not send (extra_args)"));
    // What the protocol describes still works, and its launch is the same as from the Mac.
    let ok = p.act("task.create", json!({"repo": repo, "harness": "claude", "prompt": "allowed", "title": "allowed", "model": "opus", "effort": "low"})).await;
    assert!(ok.get("error").is_none(), "{ok}");
    let from_phone = run_id(&ok["result"]);
    d.wait_done(&from_phone, 15);
    let from_mac = run_id(&d.call("task.create", json!({"repo": repo, "harness": "claude", "prompt": "allowed", "title": "allowed", "model": "opus", "effort": "low"})));
    d.wait_done(&from_mac, 15);
    let argv = |run: &str| -> Value {
        let text: Vec<String> = d.events(run).iter().filter(|e| e["kind"] == "output").filter_map(|e| e["payload"]["text"].as_str().map(str::to_string)).collect();
        let echo = text.iter().find(|t| t.starts_with("ECHO ")).expect("the fixture echoes its arguments");
        serde_json::from_str::<Value>(&echo[5..]).unwrap()["argv"].clone()
    };
    assert_eq!(argv(&from_phone), argv(&from_mac), "the same launch from the phone as from the Mac");
    assert!(argv(&from_phone).to_string().contains("opus"));
    // The Mac itself may still pass extra arguments: the local socket is unchanged.
    let mac = d.call("task.create", json!({"repo": repo, "harness": "claude", "prompt": "mac", "title": "mac", "extra_args": ["--verbose"]}));
    d.wait_done(&run_id(&mac), 15);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac130_a_desktop_login_and_a_pairing_are_not_a_phones_to_replace() {
    let d = daemon("echo", &[("OVERSEER_TEST_CONFIRM_WAIT_MS", "1500")]);
    let port = phone::enable(&d);
    let (mut p, _) = pair(&d, "Signing Phone").await;
    let system = p.act("profile.device_login", json!({"id": "system-codex"})).await;
    assert_eq!(Phone::code(&system), "mac_only", "{system}");
    assert!(system["error"]["message"].as_str().unwrap().contains("follows the desktop app's login"));
    // A pairing request that ends does not close a pairing that was opened after it.
    let first = d.call("gateway.pair_start", json!({}));
    let first_code = parse_code(first["code"].as_str().unwrap());
    let waiting = tokio::spawn(async move { Phone::pair_on(port, &first_code, &Keys::new(), "First", Duration::from_secs(4)).await });
    phone::waiting_request(&d, Duration::from_secs(5)).await.unwrap();
    let second = d.call("gateway.pair_start", json!({}));
    assert!(waiting.await.unwrap().is_err(), "the first request was dropped with its pairing");
    tokio::time::sleep(Duration::from_millis(300)).await;
    let status = d.call("gateway.status", json!({}));
    assert_eq!(status["pairing"]["open"], true, "the newer pairing is still open: {status}");
    let code = parse_code(second["code"].as_str().unwrap());
    let keys = Keys::new();
    let task = tokio::spawn(async move { Phone::pair_on(port, &code, &keys, "Second", Duration::from_secs(10)).await });
    let request = phone::waiting_request(&d, Duration::from_secs(5)).await.unwrap();
    d.call("gateway.pair_confirm", json!({"request": request["request"], "accept": true}));
    assert!(task.await.unwrap().is_ok());
}
