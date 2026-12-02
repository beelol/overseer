//! Real local socket clients share pins and editor link schemes through client preferences.
mod common;
use common::*;
use serde_json::json;

#[test]
fn pins_merge_across_clients_and_archived_agents_do_not_reappear() {
    let d = Daemon::start(&[]);
    let temp = tmp(); let repository = repo(temp.path());
    let a = d.generic(&repository, "worktree", "/bin/true", &[]);
    let b = d.generic(&repository, "worktree", "/bin/true", &[]);
    let aid = run_id(&a); let bid = run_id(&b);
    d.wait_done(&aid, 10); d.wait_done(&bid, 10);
    d.call("client.preferences.set", json!({"pin":{"run_id":aid,"on":true}}));
    d.call("client.preferences.set", json!({"pin":{"run_id":bid,"on":true}}));
    let value = d.call("client.preferences.get", json!({}));
    assert!(value["pins"].as_array().unwrap().contains(&json!(aid)));
    assert!(value["pins"].as_array().unwrap().contains(&json!(bid)));
    d.call("client.preferences.set", json!({"pin":{"run_id":aid,"on":false}}));
    assert_eq!(d.call("client.preferences.get", json!({}))["pins"], json!([bid]));
    d.call("task.archive", json!({"task_id":b["task"]["id"],"archived":true}));
    assert_eq!(d.call("client.preferences.get", json!({}))["pins"], json!([]));
    assert!(d.try_call("client.preferences.set", json!({"pin":{"run_id":bid,"on":true}})).is_err());
    assert!(d.try_call("client.preferences.set", json!({"pin":{"run_id":"missing","on":true}})).is_err());
}

struct EditorClient {
    stream: std::os::unix::net::UnixStream,
    reader: std::io::BufReader<std::os::unix::net::UnixStream>,
    next: u64,
}
impl EditorClient {
    fn new(d: &Daemon, client: &str) -> Self {
        let stream=std::os::unix::net::UnixStream::connect(d.socket()).unwrap();
        stream.set_read_timeout(Some(std::time::Duration::from_secs(5))).unwrap();
        let reader=std::io::BufReader::new(stream.try_clone().unwrap());
        let mut editor=Self {stream,reader,next:0};
        assert!(editor.call("hello",json!({"client":client}))["error"].is_null());editor
    }
    fn call(&mut self, method: &str, params: serde_json::Value) -> serde_json::Value {
        use std::io::{BufRead,Write};self.next+=1;
        writeln!(self.stream,"{}",json!({"id":self.next,"method":method,"params":params})).unwrap();
        let mut line=String::new();self.reader.read_line(&mut line).unwrap();serde_json::from_str(&line).unwrap()
    }
}
#[test]
fn local_editor_host_links_follow_focus_and_recover_from_disconnect_and_reconnect() {
    let d=Daemon::start(&[]);
    let scheme=||d.call("menubar.snapshot",json!({}))["uri_scheme"].as_str().unwrap().to_string();
    assert_eq!(scheme(),"overseer-desktop","with no host and nothing saved, links open the Overseer app");
    let mut code=EditorClient::new(&d,"vscode");
    assert!(code.call("ui.window",json!({"focused":true,"uri_scheme":"code-oss"}))["error"].is_null());
    let mut app=EditorClient::new(&d,"vscode");
    assert!(app.call("ui.window",json!({"focused":false,"uri_scheme":"overseer-desktop"}))["error"].is_null());
    assert_eq!(scheme(),"code-oss","a background standalone does not steal the focused editor");
    assert!(app.call("ui.window",json!({"focused":true,"uri_scheme":"overseer-desktop"}))["error"].is_null());
    assert_eq!(scheme(),"overseer-desktop");
    assert!(!app.call("ui.window",json!({"focused":true,"uri_scheme":"file"}))["error"].is_null());
    assert_eq!(scheme(),"overseer-desktop","an unknown scheme cannot replace a valid host");
    drop(app);
    let end=std::time::Instant::now()+std::time::Duration::from_secs(2);
    while scheme()!="code-oss"&&std::time::Instant::now()<end {std::thread::sleep(std::time::Duration::from_millis(10));}
    assert_eq!(scheme(),"code-oss","a disconnected host cannot override a connected editor");
    assert!(code.call("ui.window",json!({"focused":true,"uri_scheme":"vscode"}))["error"].is_null());
    assert_eq!(scheme(),"overseer-desktop","a host reporting VS Code's scheme (retired) gets links to the Overseer app");
    let mut reconnected=EditorClient::new(&d,"vscode");
    assert!(reconnected.call("ui.window",json!({"focused":true,"uri_scheme":"overseer-dev-app"}))["error"].is_null());
    assert_eq!(scheme(),"overseer-dev-app");
    assert!(code.call("ui.window",json!({"focused":true,"uri_scheme":"code-oss"}))["error"].is_null());
    assert_eq!(scheme(),"code-oss","focus recency is deterministic even in the same millisecond");
}
#[test]
fn a_saved_vscode_preference_from_before_vscode_was_retired_opens_the_overseer_app() {
    let d=Daemon::start(&[]);
    let scheme=||d.call("menubar.snapshot",json!({}))["uri_scheme"].as_str().unwrap().to_string();
    let gone=||{let end=std::time::Instant::now()+std::time::Duration::from_secs(5);
        while d.call("daemon.clients",json!({}))["ui"].as_u64()!=Some(0)&&std::time::Instant::now()<end {std::thread::sleep(std::time::Duration::from_millis(10));}
        assert_eq!(d.call("daemon.clients",json!({}))["ui"],0,"the window is gone");};
    // A VS Code window saved its scheme as the preference, then went away: only the saved value is left.
    let mut code=EditorClient::new(&d,"vscode");
    assert!(code.call("ui.window",json!({"focused":true,"uri_scheme":"vscode-insiders"}))["error"].is_null());
    drop(code); gone();
    assert_eq!(scheme(),"overseer-desktop","the saved VS Code preference still reads, and opens the Overseer app");
    // A saved Overseer app scheme is used as it was.
    let mut dev=EditorClient::new(&d,"vscode");
    assert!(dev.call("ui.window",json!({"focused":true,"uri_scheme":"overseer-dev-app"}))["error"].is_null());
    drop(dev); gone();
    assert_eq!(scheme(),"overseer-dev-app","a saved Overseer Dev preference is kept");
}
#[test]
fn a_saved_scheme_from_before_overseer_dev_was_renamed_falls_back_to_the_overseer_app() {
    let d=Daemon::start(&[]);
    // An older Overseer Dev saved its old scheme; this build does not know it, so links open the default.
    let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    db.execute("INSERT INTO meta(key,value) VALUES('client.editor_scheme.v1','overseer-standalone-dev') ON CONFLICT(key) DO UPDATE SET value=excluded.value",[]).unwrap();
    let snapshot=d.call("menubar.snapshot",json!({}));
    assert_eq!(snapshot["uri_scheme"],"overseer-desktop","{snapshot}");
    let stored:String=db.query_row("SELECT value FROM meta WHERE key='client.editor_scheme.v1'",[],|r|r.get(0)).unwrap();
    assert_eq!(stored,"overseer-standalone-dev","reading does not rewrite the saved value");
}
#[test]
fn arbitrary_local_connections_cannot_register_editor_scheme_metadata() {
    let d=Daemon::start(&[]);let mut unknown=EditorClient::new(&d,"arbitrary-tool");
    assert!(!unknown.call("ui.window",json!({"focused":true,"uri_scheme":"overseer-desktop"}))["error"].is_null());
    assert_eq!(d.call("menubar.snapshot",json!({}))["uri_scheme"],"overseer-desktop");
}

