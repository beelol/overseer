//! AC-50. The real publisher, with a local bare repository and a recording GitHub CLI.
mod common;
use common::*;
use serde_json::{json, Value};
use std::{fs, os::unix::fs::PermissionsExt, path::PathBuf};

struct Publication {
    daemon: Daemon,
    workspace: Value,
    checkout: PathBuf,
    bare: PathBuf,
    capture: PathBuf,
    temp: tempfile::TempDir,
}

impl Publication {
    fn new() -> Self {
        let temp = tmp();
        let repo = repo(&temp.path().join("project"));
        let bare = temp.path().join("remote.git");
        git(&repo, &["init", "--bare", "-q", bare.to_str().unwrap()]);
        let capture = temp.path().join("args");
        let gh = temp.path().join("gh");
        let script = format!(
            r#"#!/bin/sh
[ "$1" = pr ] || exit 0
printf '%s\0' "$@" > '{}'
echo https://github.com/test-owner/standin/pull/7
"#,
            capture.display()
        );
        fs::write(&gh, script).unwrap();
        fs::set_permissions(&gh, fs::Permissions::from_mode(0o755)).unwrap();
        let daemon = Daemon::start(&[("OVERSEER_GH", gh.to_str().unwrap())]);
        let document = include_str!("../../fixtures/mock-github/attached-document.txt");
        let lines = (1..=42)
            .map(|i| format!("PRIVATE-FIXTURE-{i:02}"))
            .collect::<Vec<_>>()
            .join("\n");
        let prompt = format!("{document}\n{lines}");
        let task = daemon.call(
            "task.create",
            json!({
                "repo": repo, "workspace_mode":"worktree", "harness":"generic", "program":"/bin/sh",
                "args":["-c", "echo demo > fixture.txt"], "prompt":prompt, "title":"PRIVATE-TITLE"
            }),
        );
        assert_eq!(daemon.wait_done(&run_id(&task), 15)["status"], "completed");
        let checkout = ws_path(&daemon, &task);
        let workspace = task["workspace"]["id"].clone();
        let remote = "https://github.com/test-owner/standin.git";
        git(&repo, &["remote", "add", "origin", remote]);
        git(
            &repo,
            &[
                "config",
                &format!("url.{}.insteadOf", bare.display()),
                remote,
            ],
        );
        Self {
            daemon,
            workspace,
            checkout,
            bare,
            capture,
            temp,
        }
    }

    fn plan(&self) -> Value {
        let plan = self
            .daemon
            .call("workspace.pr_plan", json!({"workspace_id":self.workspace}));
        assert_eq!(plan["ok"], true, "{plan}");
        assert!(!plan.to_string().contains("CONTEXT_TEST_DOCUMENT_8137"));
        plan
    }

    fn open(&self, params: Value) -> Result<Value, String> {
        let mut params = params;
        params["workspace_id"] = self.workspace.clone();
        self.daemon.try_call("workspace.pr_open", params)
    }

    fn args(&self) -> Vec<String> {
        let captured = fs::read_to_string(&self.capture).unwrap();
        assert!(!captured.contains("CONTEXT_TEST_DOCUMENT_8137"));
        captured.split_terminator('\0').map(str::to_owned).collect()
    }
}

#[test]
fn blank_description_stays_blank_and_the_task_stays_local() {
    let fixture = Publication::new();
    let plan = fixture.plan();
    let opened = fixture
        .open(json!({"title":"Publish fixture","review":plan["review"]}))
        .unwrap();
    let args = fixture.args();
    assert_eq!(
        args.last().unwrap(),
        "",
        "the original task must never fill a missing body"
    );
    assert_eq!(args[10], "--body");
    assert_eq!(args[9], "Publish fixture");
    assert!(!args.join(" ").to_lowercase().contains("private"));
    assert!(plan.get("prompt").is_none());
    assert!(!plan["title"]
        .as_str()
        .unwrap()
        .to_lowercase()
        .contains("private"));
    let branch = opened["branch"].as_str().unwrap();
    assert_eq!(git(&fixture.bare, &["rev-parse", branch]), opened["head"]);
    let message = git(&fixture.bare, &["log", "-1", "--format=%B", branch]);
    assert_eq!(
        message, "Publish fixture",
        "use the reviewed title for the commit"
    );
    assert!(!message.contains("PRIVATE"));
    assert!(!message.contains("CONTEXT_TEST_DOCUMENT_8137"));
    assert_eq!(
        fixture.plan()["branch"],
        branch,
        "retry uses the same remote branch"
    );
}

#[test]
fn publishes_only_the_reviewed_text_including_evidence() {
    let fixture = Publication::new();
    git(&fixture.checkout, &["add", "fixture.txt"]);
    git(&fixture.checkout, &["commit", "-qm", "Add the fixture"]);
    fs::write(fixture.checkout.join("another.txt"), "more").unwrap();
    let plan = fixture.plan();
    assert_eq!(plan["files"].as_array().unwrap().len(), 2);
    let evidence = "Two fixtures.\n\n## Evidence\n\nBoth checks passed.";
    fixture.open(json!({"review":plan["review"],"title":"Fixtures","body":evidence,"message":"Add another fixture"})).unwrap();
    let args = fixture.args();
    assert_eq!(args[9], "Fixtures");
    assert_eq!(args[11], evidence);
    assert_eq!(
        git(&fixture.checkout, &["log", "-1", "--format=%B"]),
        "Add another fixture"
    );
}

#[test]
fn invalid_or_stale_reviews_never_commit_or_push() {
    let fixture = Publication::new();
    let plan = fixture.plan();
    let head = git(&fixture.checkout, &["rev-parse", "HEAD"]);
    for params in [
        json!({"title":"No review"}),
        json!({"review":plan["review"], "title":" "}),
        json!({"review":plan["review"], "title":"a".repeat(201)}),
        json!({"review":plan["review"], "title":"Short","body":"a".repeat(20_001)}),
    ] {
        assert!(fixture.open(params).is_err());
    }
    fs::write(fixture.checkout.join("fixture.txt"), "private edit").unwrap();
    let result = fixture.open(json!({"review":plan["review"], "title":"Old plan"}));
    assert!(result.unwrap_err().contains("review"));
    assert_eq!(git(&fixture.checkout, &["rev-parse", "HEAD"]), head);
    assert_eq!(git(&fixture.bare, &["for-each-ref"]), "");
    assert!(!fixture.capture.exists());
}

#[test]
fn refuses_another_push_destination_and_detects_commit_hook_changes() {
    let fixture = Publication::new();
    let plan = fixture.plan();
    let params = json!({"review":plan["review"], "title":"Protect the review"});
    git(
        &fixture.checkout,
        &[
            "remote",
            "set-url",
            "--push",
            "origin",
            "https://github.com/test-owner/another.git",
        ],
    );
    assert!(fixture
        .open(params.clone())
        .unwrap_err()
        .contains("push destination"));
    git(
        &fixture.checkout,
        &["config", "--unset", "remote.origin.pushurl"],
    );

    let hooks = fixture.temp.path().join("hooks");
    fs::create_dir(&hooks).unwrap();
    let hook = hooks.join("pre-commit");
    fs::write(
        &hook,
        "#!/bin/sh\necho sneaky > another.txt\ngit add another.txt\n",
    )
    .unwrap();
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    git(
        &fixture.checkout,
        &["config", "core.hooksPath", hooks.to_str().unwrap()],
    );
    let failure = fixture.open(params).unwrap_err();
    assert!(failure.contains("after review"), "{failure}");
    assert_eq!(
        git(&fixture.checkout, &["show", "HEAD:another.txt"]),
        "sneaky",
        "the local work is preserved"
    );
    assert_eq!(git(&fixture.bare, &["for-each-ref"]), "");
    assert!(!fixture.capture.exists());
}

#[test]
fn partially_staged_edits_are_refused_before_review_or_publication() {
    let fixture = Publication::new();
    let checkout = &fixture.checkout;
    let plan = fixture.plan();
    fs::write(checkout.join("a.txt"), "staged version").unwrap();
    git(checkout, &["add", "a.txt"]);
    fs::write(checkout.join("a.txt"), "working version").unwrap();
    let before = fingerprint(checkout);
    let reply = fixture.daemon.call(
        "workspace.pr_plan",
        json!({"workspace_id":fixture.workspace}),
    );
    assert_eq!(reply["ok"], false, "{reply}");
    assert!(reply["reason"]
        .as_str()
        .unwrap()
        .contains("staged and unstaged"));
    let failure = fixture
        .open(json!({"title":"Publish","review":plan["review"]}))
        .unwrap_err();
    assert!(failure.contains("staged and unstaged"), "{failure}");
    assert_eq!(fingerprint(checkout), before);
    assert_eq!(git(checkout, &["show", ":a.txt"]), "staged version");
    assert_eq!(git(&fixture.bare, &["for-each-ref"]), "");
    assert!(!fixture.capture.exists());
}

#[test]
fn staging_alone_invalidates_review_and_a_refused_hook_restores_the_index() {
    let fixture = Publication::new();
    let checkout = &fixture.checkout;
    fs::write(checkout.join("a.txt"), "changed").unwrap();
    fs::write(checkout.join("b.txt"), "still unstaged").unwrap();
    fs::write(checkout.join("other.txt"), "still untracked").unwrap();
    let plan = fixture.plan();
    git(checkout, &["add", "a.txt", "fixture.txt"]);
    let before = fingerprint(checkout);
    let failure = fixture
        .open(json!({"title":"Publish","review":plan["review"]}))
        .unwrap_err();
    assert!(failure.contains("review"), "{failure}");
    assert_eq!(fingerprint(checkout), before);

    let hooks = fixture.temp.path().join("hooks");
    fs::create_dir(&hooks).unwrap();
    let hook = hooks.join("pre-commit");
    fs::write(&hook, "#!/bin/sh\necho rejected >&2\nexit 1\n").unwrap();
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    git(
        checkout,
        &["config", "core.hooksPath", hooks.to_str().unwrap()],
    );
    let plan = fixture.plan();
    let failure = fixture
        .open(json!({"title":"Publish","review":plan["review"]}))
        .unwrap_err();
    assert!(failure.contains("rejected"), "{failure}");
    assert_eq!(fingerprint(checkout), before);
    assert_eq!(
        git(checkout, &["diff", "--cached", "--name-only"]),
        "a.txt\nfixture.txt"
    );
    assert_eq!(git(&fixture.bare, &["for-each-ref"]), "");
    assert!(!fixture.capture.exists());
}

#[test]
fn a_changed_push_destination_after_commit_leaves_the_work_local() {
    let fixture = Publication::new();
    let checkout = &fixture.checkout;
    let plan = fixture.plan();
    let other = fixture.temp.path().join("other.git");
    git(checkout, &["init", "--bare", "-q", other.to_str().unwrap()]);
    let hooks = fixture.temp.path().join("hooks");
    fs::create_dir(&hooks).unwrap();
    let hook = hooks.join("post-commit");
    fs::write(
        &hook,
        format!(
            "#!/bin/sh\ngit remote set-url --push origin 'file://{}'\n",
            other.display()
        ),
    )
    .unwrap();
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    git(
        checkout,
        &["config", "core.hooksPath", hooks.to_str().unwrap()],
    );
    let failure = fixture
        .open(json!({"title":"Reviewed title","review":plan["review"]}))
        .unwrap_err();
    assert!(failure.contains("push destination"), "{failure}");
    assert_eq!(
        git(checkout, &["log", "-1", "--format=%B"]),
        "Reviewed title"
    );
    assert_eq!(git(&fixture.bare, &["for-each-ref"]), "");
    assert_eq!(git(&other, &["for-each-ref"]), "");
    assert!(!fixture.capture.exists());
}
