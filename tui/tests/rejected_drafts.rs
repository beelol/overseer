//! A real isolated daemon can refuse a follow-up after the owner has started typing another.
mod support;
use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use overseer_tui::app::Mode;
use serde_json::json;
use std::path::Path;
use support::*;

#[test]
fn rejected_follow_up_survives_a_newer_edit_without_sending_either_draft() {
    let t = tempfile::tempdir().unwrap();
    let repo = repo(&t.path().join("repo"));
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("fixtures/fake-harness/claude-fixture.js");
    let d = Daemon::start(&[
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE", "echo"),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE"),
        ("OVERSEER_CONTINUITY_PROBES", "off"),
        ("OVERSEER_PUBLIC_STATUS", "off"),
    ]);
    let create = |title: &str| {
        let created = d.ctl(
            "task.create",
            json!({"repo":repo,"harness":"claude","title":title,"prompt":"start"}),
        );
        let run = created["run"]["id"].as_str().unwrap().to_string();
        assert_eq!(d.wait_status(&run, |s| s == "completed", 20), "completed");
        run
    };
    let contacts = create("Contacts");
    let sales = create("Sales");
    d.ctl("agent.hold", json!({"run_id":contacts,"reason":"review","by":"owner"}));
    let mut ui = Tui::attach(&d, 120, 36);
    ui.app.focus = Some(contacts.clone());
    let rejected = "Filter by region\nKeep current sort";
    let newer = "Add a notes column";
    ui.key(KeyCode::Char('i'));
    ui.app.paste(rejected);
    // No receive batch between Enter and starting the second draft.
    ui.app.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE));
    ui.app.handle_key(KeyEvent::new(KeyCode::Char('i'), KeyModifiers::NONE));
    ui.app.paste(newer);
    ui.until(10, |app| {
        app.notice
            .as_ref()
            .is_some_and(|(text, _, _)| text.starts_with("Not sent"))
    });
    assert_eq!(ui.app.drafts[&contacts], newer);
    assert_eq!(ui.app.mode, Mode::Compose);
    ui.key_mod(KeyCode::Char('r'), KeyModifiers::CONTROL);
    assert_eq!(ui.app.drafts[&contacts], rejected);
    assert!(
        ui.screen().contains("ctrl+r"),
        "the way back to the newer draft is visible"
    );
    ui.key_mod(KeyCode::Char('r'), KeyModifiers::CONTROL);
    assert_eq!(ui.app.drafts[&contacts], newer);
    ui.key(KeyCode::Esc);
    ui.app.focus = Some(sales.clone());
    ui.key(KeyCode::Char('i'));
    ui.key_mod(KeyCode::Char('r'), KeyModifiers::CONTROL);
    assert!(
        !ui.app.drafts.contains_key(&sales),
        "saved text belongs only to its own agent"
    );
    ui.key(KeyCode::Esc);
    ui.app.focus = Some(contacts.clone());
    ui.key(KeyCode::Char('i'));
    ui.key_mod(KeyCode::Char('u'), KeyModifiers::CONTROL);
    ui.key(KeyCode::Esc);
    ui.key_mod(KeyCode::Char('c'), KeyModifiers::CONTROL);
    assert!(!ui.app.quit, "a saved draft protects against accidental quit");
    ui.key(KeyCode::Char('n'));
    ui.key(KeyCode::Char('i'));
    ui.key_mod(KeyCode::Char('r'), KeyModifiers::CONTROL);
    assert_eq!(ui.app.drafts[&contacts], rejected);
    assert_eq!(
        d.ctl("run.turns", json!({"run_id":contacts})).as_array().unwrap().len(),
        1
    );
    d.ctl("agent.release", json!({"run_id":contacts,"by":"owner"}));
    ui.key(KeyCode::Enter);
    ui.until(10, |_| {
        d.ctl("run.turns", json!({"run_id":contacts})).as_array().unwrap().len() == 2
    });
    assert_eq!(d.ctl("run.turns", json!({"run_id":contacts}))[1]["prompt"], rejected);
    assert_eq!(d.wait_status(&contacts, |s| s == "completed", 20), "completed");
}
