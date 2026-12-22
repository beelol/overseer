//! A synthetic Ollama server can list remote proxies under ordinary names.
//! No cloud provider or model is contacted by this test.
mod common;
#[path = "common/ollama.rs"]
mod ollama;
#[path = "common/world.rs"]
mod world;

use common::{repo, repo_root, tmp};
use serde_json::json;

#[test]
fn cloud_aliases_cannot_start_a_local_turn_or_overwrite_a_context_tag() {
    let o = ollama::Ollama::start();
    let local = |name: &str, parent: &str, size| {
        ollama::model(
            name,
            parent,
            size,
            "qwen",
            32,
            json!(4),
            128,
            4000000000,
            32768,
            None,
            &["tools"],
        )
    };
    let size = 3 * ollama::GIB;
    let (mut entry, show) = local("copied:4b", "", size);
    entry["remote_model"] = json!("upstream");
    o.install((entry, show));
    o.install(local("copy:4b", "", size));
    let (entry, mut show) = local("ordinary:4b", "", size + 1);
    show["remote_host"] = json!("fixture");
    o.install((entry, show));
    o.install(local("derived:16k", "ordinary:4b", size + 2));
    o.install(local("sample:4b-cloud", "", size + 3));
    o.install(local("local:4b", "", size + 4));
    let (entry, mut show) = local("overseer/local-4b:16k", "", size + 5);
    show["remote_model"] = json!("remote");
    o.install((entry, show));

    let world = world::World::new();
    let harness = repo_root().join("fixtures/fake-harness/opencode-serve-fixture.js");
    let d = world.start(
        &o.url(),
        &[("OVERSEER_OPENCODE_PATH", harness.to_str().unwrap())],
    );
    let root = tmp();
    let checkout = repo(&root.path().join("project"));
    let available = d.call("local.models", json!({}));
    let tags: Vec<_> = available["models"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["installed"] == true)
        .map(|m| m["tag"].as_str().unwrap())
        .collect();
    assert_eq!(tags, ["local:4b"]);
    for name in [
        "sample:4b-cloud",
        "ordinary:4b",
        "copied:4b",
        "copy:4b",
        "derived:16k",
    ] {
        let task = d.call(
            "task.create",
            json!({
                "repo":checkout, "harness":"opencode-serve","profile_id":"local-ollama",
                "model":format!("ollama/{name}"),"prompt":"Read the sample."
            }),
        );
        assert!(task["launch_error"]
            .as_str()
            .is_some_and(|e| e.contains("not installed in Ollama")));
        let run = d.run(task["run"]["id"].as_str().unwrap());
        assert_eq!(run["status"], "failed");
    }
    assert!(d
        .try_call("local.load", json!({"tag":"local:4b","context":16384}))
        .is_err());
    let state = o.state.lock().unwrap();
    assert!(!state.requests.iter().any(|(_, path, _)| matches!(
        path.as_str(),
        "/api/create" | "/api/generate" | "/api/pull"
    )));
}
