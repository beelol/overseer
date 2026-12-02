//! Exercises the gateway from peer admission through encrypted RPC. The test supplies the
//! accepted peer address and a duplex byte stream in place of a bound network interface.
use super::*;
use crate::server::dispatch;
use tokio::io::{duplex, DuplexStream};

fn destination(route: Route) -> IpAddr {
    match route {
        Route::Lan => Ipv4Addr::LOCALHOST,
        Route::Tailnet(ip) => ip,
    }
    .into()
}

fn fixture(route: Route) -> (Arc<Daemon>, watch::Receiver<bool>) {
    let d = Daemon::open().unwrap();
    let _ = d.gateway.rt.set(tokio::runtime::Handle::current());
    // Drive network changes explicitly, without consulting the test machine's Tailscale.
    d.gateway.network_worker.set(()).unwrap();
    let (stop, rx) = watch::channel(false);
    let install = |d: &Arc<Daemon>, selected, port| {
        assert_eq!(selected, route);
        *d.gateway.listening.lock().unwrap() = Some(Listening {
            route: selected,
            port,
            stop: stop.clone(),
            mdns: None,
        });
        Ok(json!({"port":port}))
    };
    if let Route::Tailnet(ip) = route {
        let initial = dispatch(&d, "gateway.standalone", &json!({})).unwrap();
        assert_eq!(initial["state"], "waiting_for_tailscale");
        assert_eq!(initial["mode"], "tailnet");
        let network = json!({"BackendState":"Running","Self":{"TailscaleIPs":[ip]},
            "Peer":{"phone":{"TailscaleIPs":["100.64.0.2"]}}});
        let snapshot = || tailnet::Network::parse(network.to_string().as_bytes());
        *d.gateway.network.lock().unwrap() = snapshot();
        let phone = "100.64.0.2".parse().unwrap();
        assert!(
            !admit_peer(&d, Route::Lan, ip.into(), phone, phone, &rx),
            "a wildcard LAN listener still requires address approval"
        );
        d.gateway.address_requests.lock().unwrap().clear();
        tailnet::reconcile_with(&d, snapshot(), |_, selected, _| {
            assert_eq!(selected, route);
            bail!("simulated port conflict")
        })
        .unwrap();
        assert_eq!(
            dispatch(&d, "gateway.status", &json!({})).unwrap()["state"],
            "port_unavailable"
        );
        assert!(d.gateway.port().is_none());
        let saved = port_override(&d);
        let mut attempts = Vec::new();
        tailnet::reconcile_with(&d, snapshot(), |d, route, port| {
            attempts.push(port);
            if port == DEFAULT_PORT {
                return Err(std::io::Error::from(std::io::ErrorKind::AddrInUse).into());
            }
            install(d, route, port)
        })
        .unwrap();
        if saved.is_none() {
            assert_eq!(attempts, [DEFAULT_PORT, DEFAULT_PORT + 1]);
        } else {
            assert_eq!(
                attempts,
                [DEFAULT_PORT + 1],
                "reuse the paired port after restart"
            );
        }
        assert_eq!(port_override(&d), Some(DEFAULT_PORT + 1));
        tailnet::reconcile_with(&d, snapshot(), |_, _, _| panic!("already listening")).unwrap();
        assert_eq!(
            dispatch(&d, "gateway.status", &json!({})).unwrap()["state"],
            "listening"
        );
    } else {
        install(&d, route, DEFAULT_PORT).unwrap();
    }
    (d, rx)
}

type Phone = WebSocketStream<DuplexStream>;

async fn connect(
    d: &Arc<Daemon>,
    ip: IpAddr,
    stop: &watch::Receiver<bool>,
) -> (Phone, tokio::task::JoinHandle<Result<()>>) {
    let route = d.gateway.listening.lock().unwrap().as_ref().unwrap().route;
    assert!(admit_peer(d, route, destination(route), ip, ip, stop));
    let (client, server) = duplex(8192);
    let session = tokio::spawn(connection(
        d.clone(),
        server,
        SocketAddr::new(ip, 12345),
        route,
        destination(route),
        stop.clone(),
        std::sync::Arc::new(tokio::sync::Semaphore::new(1)).try_acquire_owned().unwrap(),
    ));
    let (ws, _) = tokio_tungstenite::client_async("ws://fixture/v1", client)
        .await
        .unwrap();
    (ws, session)
}

async fn hello(ws: &mut Phone, hs: &mut snow::HandshakeState, kind: u8, counter: u64) {
    let mut first = vec![noise::FRAME_VERSION, kind];
    let hello =
        json!({"name":"Fixture phone", "platform":"ios", "counter": counter, "instance":null});
    let mut buffer = [0u8; 1024];
    let len = hs
        .write_message(hello.to_string().as_bytes(), &mut buffer)
        .unwrap();
    first.extend_from_slice(&buffer[..len]);
    ws.send(Message::Binary(first.into())).await.unwrap();
}

async fn handshake_reply(ws: &mut Phone, hs: &mut snow::HandshakeState) -> Value {
    let frame = next_binary(ws).await.unwrap();
    let mut data = vec![0; frame.len()];
    let n = hs.read_message(&frame, &mut data).unwrap();
    serde_json::from_slice(&data[..n]).unwrap()
}

async fn exchange(route: Route) {
    let ip = "100.64.0.2".parse().unwrap();
    let (d, stop) = fixture(route);
    let public_peer = "203.0.113.12".parse().unwrap();
    assert!(!admit_peer(
        &d,
        route,
        destination(route),
        public_peer,
        public_peer,
        &stop
    ));
    assert_eq!(
        dispatch(&d, "gateway.status", &json!({})).unwrap()["address_requests"],
        json!([])
    );
    if route == Route::Lan {
        assert!(!admit_peer(&d, route, destination(route), ip, ip, &stop));
        let status = dispatch(&d, "gateway.status", &json!({})).unwrap();
        let row = &status["address_requests"][0];
        assert_eq!(row["address"], ip.to_string());
        dispatch(
            &d,
            "gateway.approve_address",
            &json!({"request":row["request"]}),
        )
        .unwrap();
    } else {
        assert_eq!(
            dispatch(&d, "gateway.status", &json!({})).unwrap()["settings"]["allow"],
            json!([])
        );
    }
    let other = "100.64.0.3".parse().unwrap();
    assert!(!admit_peer(
        &d,
        route,
        destination(route),
        other,
        other,
        &stop
    ));

    let keys = noise::generate_keypair().unwrap();
    let public = d.gateway.identity().unwrap().public.clone();
    let version = noise::FRAME_VERSION;
    let (mut ws, session) = connect(&d, ip, &stop).await;
    let mut unknown =
        noise::initiator_version(noise::Kind::Session, version, &keys.private, &public, None)
            .unwrap();
    hello(&mut ws, &mut unknown, noise::KIND_SESSION, 1).await;
    assert!(
        next_binary(&mut ws).await.is_none(),
        "an approved address alone cannot open a session"
    );
    session.await.unwrap().unwrap();

    let code = dispatch(&d, "gateway.pair_start", &json!({})).unwrap();
    let bytes = base32::decode(
        code["code"]
            .as_str()
            .unwrap()
            .strip_prefix("OVSR1-")
            .unwrap(),
    )
    .unwrap();
    assert_eq!(&bytes[1..33], public.as_slice());
    if let Route::Tailnet(local) = route {
        assert_eq!(code["addresses"], json!([local]));
        assert_eq!(u16::from_be_bytes([bytes[49], bytes[50]]), DEFAULT_PORT + 1);
        assert_eq!(bytes[51], 1);
        assert_eq!(&bytes[53..], local.to_string().as_bytes());
        assert_eq!(usize::from(bytes[52]), bytes.len() - 53);
    }
    let psk = noise::psk_from_secret(&bytes[33..49]);
    let mut hs = noise::initiator_version(
        noise::Kind::Pairing,
        version,
        &keys.private,
        &public,
        Some(&psk),
    )
    .unwrap();
    let (mut ws, session) = connect(&d, ip, &stop).await;
    hello(&mut ws, &mut hs, noise::KIND_PAIRING, 1).await;
    loop {
        let status = dispatch(&d, "gateway.status", &json!({})).unwrap();
        let row = &status["pairing"]["waiting"][0];
        if let Some(request) = row["request"].as_str() {
            assert_eq!(row["address"], ip.to_string());
            assert_eq!(status["paired"], 0);
            dispatch(
                &d,
                "gateway.pair_confirm",
                &json!({"request": request, "accept": true}),
            )
            .unwrap();
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let device = handshake_reply(&mut ws, &mut hs).await["device"]
        .as_str()
        .unwrap()
        .to_owned();
    ws.close(None).await.unwrap();
    session.await.unwrap().unwrap();
    drop(d);

    let (d, stop) = fixture(route);
    let (mut ws, session) = connect(&d, ip, &stop).await;
    let mut hs =
        noise::initiator_version(noise::Kind::Session, version, &keys.private, &public, None)
            .unwrap();
    hello(&mut ws, &mut hs, noise::KIND_SESSION, 2).await;
    assert_eq!(handshake_reply(&mut ws, &mut hs).await["device"], device);
    let mut transport = hs.into_transport_mode().unwrap();
    let mut opener = noise::Opener::new(65536);
    let text = "What happened while I was away?";
    let mut ask = async |method: &str, params: Value, rid: &str| {
        let request = json!({"id":1, "method":method, "params":params, "request_id":rid});
        for frame in noise::seal(&mut transport, request.to_string().as_bytes()).unwrap() {
            ws.send(Message::Binary(frame.into())).await.unwrap();
        }
        let frame = next_binary(&mut ws).await.unwrap();
        serde_json::from_slice::<Value>(&opener.open(&mut transport, &frame).unwrap().unwrap())
            .unwrap()
    };
    assert_eq!(
        ask("hello", json!({}), "").await["result"]["device"]["id"],
        device
    );
    for mac_only in [
        "gateway.approve_address",
        "gateway.standalone",
        "gateway.enable",
    ] {
        assert_eq!(
            ask(mac_only, json!({}), "").await["error"]["code"],
            "mac_only"
        );
    }
    // A real conversation RPC that the daemon can answer without starting a paid model.
    let reply = ask("overseer.send", json!({"text":text}), "phone-message-1").await;
    assert_eq!(reply["result"]["message"]["surface"], "phone", "{reply}");
    assert_eq!(reply["result"]["message"]["text"], text);
    assert_eq!(reply["result"]["reply"]["source"], "overseer");
    assert_eq!(
        ask("overseer.send", json!({"text":text}), "phone-message-1").await,
        reply
    );
    if matches!(route, Route::Tailnet(_)) {
        // Read the same conversation through the standalone daemon's local API and
        // through the paired phone. A successful send alone doesn't prove readback.
        let desktop_turn =
            dispatch(&d, "overseer.send", &json!({"text":"What did I miss?"})).unwrap();
        let desktop = dispatch(&d, "overseer.session", &json!({})).unwrap();
        let phone = ask("overseer.session", json!({}), "").await;
        assert!(desktop["id"].as_str().is_some_and(|id| !id.is_empty()));
        assert_eq!(phone["result"]["id"], desktop["id"]);
        assert_eq!(phone["result"]["messages"], desktop["messages"]);
        let messages = desktop["messages"].as_array().unwrap();
        for turn in [&reply["result"], &desktop_turn] {
            for key in ["message", "reply"] {
                let message = &turn[key];
                assert!(message["id"].as_str().is_some_and(|id| !id.is_empty()));
                assert!(message["text"]
                    .as_str()
                    .is_some_and(|text| !text.is_empty()));
                assert!(messages.contains(message));
            }
        }
        // A known repository's setup deliberately pauses before the provider launches.
        // Read its real subprocess output back through the phone, without a paid turn.
        let repo = tempfile::tempdir().unwrap();
        let git = |args: &[&str]| {
            assert!(std::process::Command::new("git")
                .args(args)
                .current_dir(repo.path())
                .status()
                .unwrap()
                .success());
        };
        git(&["init", "-q", "-b", "main"]);
        git(&[
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "commit",
            "--allow-empty",
            "-qm",
            "Fixture",
        ]);
        let seeded = dispatch(
            &d,
            "task.create",
            &json!({
                "repo": repo.path(), "harness":"claude", "prompt":"register fixture repository",
                "worktree_setup":"echo phone-test-output && exit 17"
            }),
        )
        .unwrap();
        let params = json!({"repo":repo.path(), "harness":"claude", "prompt":"phone fixture task"});
        let made = ask("task.create", params.clone(), "phone-task-1").await;
        let run = made["result"]["run"]["id"]
            .as_str()
            .expect("phone created a run");
        assert_eq!(made["result"]["task"]["prompt"], "phone fixture task");
        assert_eq!(ask("task.create", params, "phone-task-1").await, made);
        for id in [seeded["run"]["id"].as_str().unwrap(), run] {
            loop {
                let reply = ask("events.list", json!({"run_id": id}), "").await;
                let events = reply["result"]["events"].as_array().unwrap();
                if events
                    .iter()
                    .any(|e| e["kind"] == "status" && e["payload"]["status"] == "waiting_for_user")
                {
                    assert!(events.iter().any(|e| e["kind"] == "worktree_setup"
                        && e["payload"]["exit_code"] == 17
                        && e["payload"]["output"]
                            .as_str()
                            .unwrap_or("")
                            .contains("phone-test-output")));
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            dispatch(
                &d,
                "run.setup.resolve",
                &json!({"run_id":id, "action":"stop"}),
            )
            .unwrap();
        }
    }
    let sent = d.store.lock().unwrap().conn.query_row(
        "SELECT COUNT(*) FROM overseer_messages WHERE source='owner' AND surface='phone' AND text=?1",
        [text], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!(sent, 1);
    dispatch(
        &d,
        "gateway.device_scope",
        &json!({"id":device,"scope":"watch"}),
    )
    .unwrap();
    assert_eq!(
        ask("overseer.send", json!({"text":text}), "watch-message-1").await["error"]["code"],
        "watch_only"
    );
    ws.close(None).await.unwrap();
    session.await.unwrap().unwrap();
    if let Route::Tailnet(_) = route {
        tailnet::reconcile(&d, None).unwrap();
        let status = dispatch(&d, "gateway.status", &json!({})).unwrap();
        assert_eq!(status["state"], "waiting_for_tailscale");
        assert_eq!(status["addresses"], json!([]));
        assert!(dispatch(&d, "gateway.pair_start", &json!({})).is_err());
        dispatch(&d, "gateway.disable", &json!({})).unwrap();
        drop(d);
        let restarted = Daemon::open().unwrap();
        restarted
            .gateway
            .rt
            .set(tokio::runtime::Handle::current())
            .unwrap();
        restarted.gateway.network_worker.set(()).unwrap();
        let initial = dispatch(&restarted, "gateway.standalone", &json!({})).unwrap();
        assert_eq!(initial["mode"], "off");
        assert_eq!(initial["paired"], 1);
        assert_eq!(
            dispatch(&restarted, "gateway.enable", &json!({"mode":"tailnet"})).unwrap()["mode"],
            "tailnet"
        );
        set_setting(&restarted, "enabled", "1").unwrap();
        assert_eq!(
            dispatch(&restarted, "gateway.standalone", &json!({})).unwrap()["mode"],
            "lan"
        );
    }
}

#[test]
fn approved_phone_pairs_and_reconnects() {
    run_isolated("approved_phone_pairs_and_reconnects", Route::Lan);
}

#[test]
fn standalone_tailnet_phone_sends_chat_and_respects_opt_out() {
    run_isolated(
        "standalone_tailnet_phone_sends_chat_and_respects_opt_out",
        Route::Tailnet("100.64.0.1".parse().unwrap()),
    );
}

fn run_isolated(name: &str, route: Route) {
    if std::env::var_os("OVERSEER_ADDRESS_SESSION_TEST_CHILD").is_some() {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            tokio::time::timeout(Duration::from_secs(10), exchange(route))
                .await
                .unwrap()
        });
        return;
    }
    let home = tempfile::tempdir().unwrap();
    let result = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            &format!("gateway::address_session_test::{name}"),
            "--nocapture",
        ])
        .env("OVERSEER_HOME", home.path())
        .env_remove("OVERSEER_INSTANCE")
        .env("OVERSEER_ADDRESS_SESSION_TEST_CHILD", "1")
        .env("OVERSEER_TEST_SYSTEM_HOME", home.path())
        .env("OVERSEER_CLAUDE_PATH", "/nonexistent/provider-disabled")
        .env("OVERSEER_CODEX_PATH", "/nonexistent/provider-disabled")
        .env("OVERSEER_OPENCODE_PATH", "/nonexistent/provider-disabled")
        .env_remove("OVERSEER_GATEWAY_PORT")
        .status()
        .unwrap();
    assert!(result.success());
}
