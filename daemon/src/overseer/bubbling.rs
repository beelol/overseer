//! Which of an agent's notices reach Overseer's own chat: one rule for the
//! daemon and the extension. The kind's entry in `protocol/notice-bubbles.json` (the same table the
//! extension's notice-model.js holds), then whose task it is: always for a task Overseer started;
//! for a task the owner started, only once the owner asked Overseer about that agent.

use crate::daemon::Daemon;
use crate::store::Run;
use serde_json::Value;

const TABLE: &str = include_str!("../../../protocol/notice-bubbles.json");

/// Whether a notice of this kind reaches Overseer's chat at all. An unknown kind does not.
pub fn kind_bubbles(kind: &str) -> bool {
    serde_json::from_str::<Value>(TABLE).ok().and_then(|t| t["bubbles"][kind].as_bool()).unwrap_or(false)
}

/// Whether `text` names `title` as whole words (letters, digits and `_` never touch it), case aside.
fn names(text: &str, title: &str) -> bool {
    let (text, title) = (text.to_lowercase(), title.trim().to_lowercase());
    if title.chars().count() < 3 {
        return false;
    }
    let word = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() || c == '_');
    let mut from = 0;
    while let Some(at) = text[from..].find(&title) {
        let start = from + at;
        let end = start + title.len();
        if !word(text[..start].chars().next_back()) && !word(text[end..].chars().next()) {
            return true;
        }
        from = start + text[start..].chars().next().map(char::len_utf8).unwrap_or(1);
    }
    false
}

/// Whether the owner asked Overseer about this agent: one of the owner's messages in Overseer's
/// session names its title, or its run id.
pub fn asked_about(messages: &[Value], run_id: &str, title: &str) -> bool {
    messages.iter().filter(|m| m["source"] == "owner").filter_map(|m| m["text"].as_str())
        .any(|t| names(t, title) || (!run_id.is_empty() && t.contains(run_id)))
}

impl Daemon {
    /// Whether Overseer started this run's task: its prompt carries Overseer's mark, or it is one of
    /// Overseer's watchers.
    pub fn started_by_overseer(&self, run: &Run) -> bool {
        self.run_role(&run.id) == "watcher"
            || self.task(&run.task_id).is_ok_and(|t| t.prompt.starts_with(super::session::FROM_OVERSEER))
    }

    /// The rule: whether a notice of `kind` from this run reaches Overseer's chat now.
    pub fn bubbles_to_overseer(&self, run: &Run, kind: &str, session: &Value) -> bool {
        kind_bubbles(kind)
            && (self.started_by_overseer(run)
                || asked_about(session["messages"].as_array().map(Vec::as_slice).unwrap_or(&[]), &run.id, &run.title))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn one_rule_per_kind_from_the_shared_table() {
        for kind in ["permission", "question", "failed", "stopped", "finished", "out_of_usage"] {
            assert!(kind_bubbles(kind), "{kind} reaches Overseer's chat");
        }
        for kind in ["limit", "switched", "routed", "anything else"] {
            assert!(!kind_bubbles(kind), "{kind} stays in the agent's chat");
        }
    }

    #[test]
    fn the_owner_asked_about_an_agent_by_its_title_or_id() {
        let said = [json!({"source": "owner", "text": "How is fix login doing?"}), json!({"source": "overseer", "text": "Add tests is working"}),
            json!({"source": "owner", "text": "and r-77?"})];
        assert!(asked_about(&said, "r1", "Fix login"), "its title, case aside");
        assert!(!asked_about(&said, "r2", "Add tests"), "Overseer's own words are not the owner asking");
        assert!(asked_about(&said, "r-77", "Docs"), "its run id");
        assert!(asked_about(&said, "r3", "Fix"), "a whole-word title");
        assert!(!asked_about(&[json!({"source": "owner", "text": "prefix"})], "z", "fix"), "never inside another word");
        assert!(!asked_about(&said, "r4", "Fi"), "a title too short to name");
    }
}
