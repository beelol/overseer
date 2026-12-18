//! Overseer's chat Unrestricted or Limited: one setting, read at every turn of the chat.
//! `full` (Unrestricted, the default) launches the chat as an ordinary session of its tool, with
//! the tool's own abilities on and Overseer's tools beside them; `restricted` (Limited) keeps them
//! off (tool_offer.rs).

use crate::daemon::Daemon;
use anyhow::{anyhow, Result};
use serde_json::{json, Value};

pub const KEY: &str = "overseer.chat_tools";
pub const FULL: &str = "full";
pub const RESTRICTED: &str = "restricted";
/// Which instructions the chat's model last got, as `<session>:<mode>:<revision>`.
const TOLD_KEY: &str = "overseer.chat_tools_told";
// Bump when shared chat instructions change so resumed chats receive them.
const INSTRUCTION_REVISION: i64 = 1;

/// Each mode with the owner's words for it and what it means.
pub const MODES: &[(&str, &str, &str)] = &[
    (FULL, "Unrestricted", "Same access as the tool it runs on"),
    (RESTRICTED, "Limited", "Reads and acts only through Overseer's own tools"),
];

fn normalize(words: &str) -> Option<&'static str> {
    let w: String = words.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect();
    match w.as_str() {
        "full" | "unrestricted" | "fulltool" | "fullharness" => Some(FULL),
        "restricted" | "limited" => Some(RESTRICTED),
        _ => None,
    }
}

pub fn label(mode: &str) -> &'static str {
    MODES.iter().find(|(m, _, _)| *m == mode).map(|(_, label, _)| *label).unwrap_or("Unrestricted")
}

/// The chat's mode: the owner's choice, else full.
pub fn mode(conn: &rusqlite::Connection) -> &'static str {
    let saved: Option<String> = conn.query_row("SELECT value FROM meta WHERE key=?1", [KEY], |r| r.get(0)).ok();
    saved.as_deref().and_then(normalize).unwrap_or(FULL)
}

/// What differs between the two instruction texts: who does the work.
pub fn own_work(mode: &str) -> &'static str {
    if mode == RESTRICTED {
        return "You never write code, edit files or run commands: agents do the work, you orchestrate them.";
    }
    "You answer and find things out with your own tools, the ones this session has besides your Overseer tools. A change to a project is made by an agent in that project's worktree, never by you in the owner's checkout. Your Overseer tools are for seeing and steering the other agents."
}

/// Codex's policy for a turn of the chat in full: the owner's default mode, and where it may write.
pub fn codex_turn_policy(task_mode: &str, folders: &[String]) -> Value {
    let (approval, sandbox) = super::modes::codex_app_policy(task_mode);
    json!({"approval": approval, "sandbox": sandbox, "writable_roots": folders})
}

impl Daemon {
    /// `overseer.chat_tools`: the chat's mode. With `mode`, sets it for the chat's next turn.
    pub fn chat_tools(&self, set: Option<&str>) -> Result<Value> {
        if let Some(words) = set.filter(|m| !m.is_empty()) {
            let m = normalize(words).ok_or_else(|| anyhow!("{words:?} is not a mode; choose Unrestricted or Limited"))?;
            self.store.lock().unwrap().conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES(?1, ?2)", rusqlite::params![KEY, m])?;
            self.emit(None, None, "overseer_chat_tools", "user", "exact", json!({"mode": m, "label": label(m)}))?;
        }
        let m = mode(&self.store.lock().unwrap().conn);
        let modes: Vec<Value> = MODES.iter().map(|(mode, label, hint)| json!({"mode": mode, "label": label, "hint": hint})).collect();
        Ok(json!({"mode": m, "label": label(m), "modes": modes}))
    }

    pub(crate) fn chat_is_full(&self) -> bool {
        mode(&self.store.lock().unwrap().conn) == FULL
    }

    /// The folders the chat may read and work in besides its own: every project that is there.
    pub(crate) fn chat_folders(&self) -> Vec<String> {
        let projects = self.usable_projects().unwrap_or_default();
        projects.iter().filter_map(|p| p["folder"].as_str().map(str::to_string)).collect()
    }

    /// True when this session's instructions have another mode or revision.
    pub(crate) fn chat_mode_changed(&self, session: &str, first: bool) -> Result<bool> {
        let store = self.store.lock().unwrap();
        let now = format!("{session}:{}:{INSTRUCTION_REVISION}", mode(&store.conn));
        // A session told nothing yet started restricted, before there were two modes.
        let was = store.meta_get(TOLD_KEY)?.filter(|t| t.starts_with(&format!("{session}:"))).unwrap_or_else(|| format!("{session}:{RESTRICTED}"));
        Ok(!first && was != now)
    }

    /// Records the mode this session's model has the instructions of: only once a turn carrying them started.
    pub(crate) fn chat_mode_told(&self, session: &str) -> Result<()> {
        let store = self.store.lock().unwrap();
        store.meta_set(TOLD_KEY, &format!("{session}:{}:{INSTRUCTION_REVISION}", mode(&store.conn)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_default_is_full_and_the_owners_words_name_each_mode() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);").unwrap();
        assert_eq!(mode(&conn), FULL);
        conn.execute("INSERT INTO meta(key, value) VALUES(?1, 'restricted')", [KEY]).unwrap();
        assert_eq!(mode(&conn), RESTRICTED);

        assert_eq!((normalize("Unrestricted"), normalize("Limited"), normalize("plan")), (Some(FULL), Some(RESTRICTED), None));
        assert_eq!((label(FULL), label(RESTRICTED)), ("Unrestricted", "Limited"));
    }

    #[test]
    fn codex_takes_the_owners_default_mode_and_the_folders_as_its_turn_policy() {
        let folders = vec!["/work/shop-api".to_string()];
        assert_eq!(codex_turn_policy("auto", &folders), json!({"approval": "never", "sandbox": "workspace-write", "writable_roots": ["/work/shop-api"]}));
        assert_eq!(codex_turn_policy("manual", &folders)["sandbox"], "read-only");
        assert_eq!(codex_turn_policy("acceptEdits", &folders)["approval"], "untrusted");
    }
}
