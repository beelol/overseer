//! The typed request and real host channels, without launching any application.
use desktop_open::{Broker, Request};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

fn request(value: Value) -> Request {
    serde_json::from_value(value).unwrap()
}

#[test]
fn selectors_and_fixed_modes_reject_commands_and_nonlocal_targets() {
    for selector in [
        json!({"kind":"name","value":"TextEdit"}),
        json!({"kind":"bundle_id","value":"com.apple.TextEdit"}),
        json!({"kind":"path","value":"/Applications/Editor 2.app"}),
    ] {
        request(json!({"application":selector})).validate().unwrap();
    }
    for value in [
        json!({"application":{"kind":"command","value":"sh"}}),
        json!({"application":{"kind":"name","value":"TextEdit"},"args":["-c","exit"]}),
        json!({"application":{"kind":"path","value":"relative.app"}}),
        json!({"application":{"kind":"name","value":"--args"}}),
        json!({"application":{"kind":"name","value":"Editor"},"path":"https://example.com"}),
        json!({"application":{"kind":"bundle_id","value":"com.example.editor"},"open_mode":"unity_project","path":"/work/game"}),
    ] {
        let parsed = serde_json::from_value::<Request>(value);
        assert!(parsed.is_err() || parsed.unwrap().validate().is_err());
    }
    request(json!({"application":{"kind":"path","value":"/Applications/Editor/2/Unity.app"},"open_mode":"unity_project","path":"/work/game"})).validate().unwrap();
}

#[test]
fn only_the_selected_connection_completes_once_and_preserves_failure() {
    let broker = Arc::new(Broker::default());
    let (sender, mut receiver) = tokio::sync::mpsc::channel(4);
    broker.register(7, sender);
    let worker = broker.clone();
    let open = std::thread::spawn(move || {
        worker.open(
            7,
            "one".into(),
            &request(json!({"application":{"kind":"name","value":"Editor"}})),
            Duration::from_secs(2),
        )
    });
    let sent = receiver.blocking_recv().unwrap();
    assert_eq!(sent["method"], "desktop_open");
    assert_eq!(sent["params"]["request"]["application"]["value"], "Editor");
    let failed = json!({"status":"failed","message":"LaunchServices error -10827"});
    assert!(broker.complete(8, "one", &failed).is_err());
    assert!(broker
        .complete(7, "one", &json!({"status":"invented"}))
        .is_err());
    broker.complete(7, "one", &failed).unwrap();
    assert!(open
        .join()
        .unwrap()
        .unwrap_err()
        .to_string()
        .contains("-10827"));
    assert!(broker.complete(7, "one", &failed).is_err());
    assert!(receiver.try_recv().is_err());
}

#[test]
fn disconnect_and_timeout_never_report_success_or_replay() {
    let broker = Arc::new(Broker::default());
    let req = request(json!({"application":{"kind":"name","value":"Editor"}}));
    assert!(broker
        .open(3, "absent".into(), &req, Duration::ZERO)
        .is_err());
    let (sender, mut receiver) = tokio::sync::mpsc::channel(4);
    broker.register(3, sender);
    let worker = broker.clone();
    let open = std::thread::spawn(move || {
        worker.open(
            3,
            "disconnect".into(),
            &request(json!({"application":{"kind":"name","value":"Editor"}})),
            Duration::from_secs(2),
        )
    });
    receiver.blocking_recv().unwrap();
    broker.disconnect(3);
    assert!(open
        .join()
        .unwrap()
        .unwrap_err()
        .to_string()
        .contains("outcome unknown"));
    assert!(!broker.supports(3));
    let (sender, mut receiver) = tokio::sync::mpsc::channel(4);
    broker.register(3, sender);
    assert!(broker
        .open(3, "timeout".into(), &req, Duration::ZERO)
        .unwrap_err()
        .to_string()
        .contains("outcome unknown"));
    receiver.blocking_recv().unwrap();
    assert!(broker
        .complete(
            3,
            "timeout",
            &json!({"status":"accepted","message":"accepted"})
        )
        .is_err());
    assert!(receiver.try_recv().is_err());
}

#[test]
fn successful_host_result_is_reported_as_acceptance() {
    let broker = Arc::new(Broker::default());
    let (sender, mut receiver) = tokio::sync::mpsc::channel(4);
    broker.register(7, sender);
    let worker = broker.clone();
    let open = std::thread::spawn(move || {
        worker.open(
            7,
            "accepted".into(),
            &request(json!({"application":{"kind":"name","value":"Editor"}})),
            Duration::from_secs(2),
        )
    });
    receiver.blocking_recv().unwrap();
    broker.complete(7, "accepted", &json!({"status":"accepted","message":"LaunchServices accepted opening Editor; readiness unverified"})).unwrap();
    assert!(open
        .join()
        .unwrap()
        .unwrap()
        .contains("readiness unverified"));
}
