//! Plan view: an agent's own plan, as its harness reports it through its typed plan channel, kept
//! as one live checklist per run. Nothing is read from prose: only these structured events change a
//! plan, and a proposed plan's Markdown is kept as the agent wrote it, never split into steps.
//!
//! The fixtures are minimal projections of recorded protocol events. They use synthetic IDs
//! and retain the versions of the tools that emitted them. We leave native tool settings alone.
//! - Claude Code: TodoWrite and ExitPlanMode inputs when present.
//! - Codex: turn/plan/updated and the completed plan item, never streamed deltas.
//! - OpenCode: a completed todowrite tool or the server's todo.updated event.
//!
//! A sub-agent's or child thread's list is not the agent's plan and is ignored by each parser.

use serde_json::{json, Value};

pub const MAX_ITEMS: usize = 50;
const MAX_TEXT: usize = 300;
/// Claude Code refuses a plan over 32768 bytes as JSON (its ExitPlanMode `validateInput`).
const MAX_PROPOSAL: usize = 32768;

#[derive(Debug, Clone, PartialEq)]
pub struct Item {
    pub text: String,
    /// What the agent says while it works on the item (Claude Code's `activeForm`).
    pub active: Option<String>,
    /// pending | in_progress | completed | cancelled
    pub status: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum PlanOp {
    /// The whole list, as each harness reports it every time.
    Replace { items: Vec<Item>, explanation: Option<String>, source: &'static str },
    /// A proposed plan in Markdown (Claude Code's ExitPlanMode, Codex's plan item).
    Propose { text: String, source: &'static str },
}

fn clip(s: &str, max: usize) -> String {
    let t = s.trim();
    if t.chars().count() <= max { t.to_string() } else { format!("{}…", t.chars().take(max - 1).collect::<String>()) }
}

/// One status vocabulary for every harness. An unknown status drops the item: never guessed.
pub fn status(raw: &str) -> Option<&'static str> {
    Some(match raw {
        "pending" => "pending",
        "in_progress" | "inProgress" => "in_progress",
        "completed" => "completed",
        "cancelled" => "cancelled",
        _ => return None,
    })
}

fn todos(list: &Value, text_key: &str, active_key: Option<&str>) -> Option<Vec<Item>> {
    let list = list.as_array()?;
    Some(list.iter().filter_map(|t| Some(Item {
        text: clip(t[text_key].as_str()?, MAX_TEXT),
        active: active_key.and_then(|k| t[k].as_str()).map(|a| clip(a, MAX_TEXT)).filter(|a| !a.is_empty()),
        status: status(t["status"].as_str()?)?.to_string(),
    })).filter(|i| !i.text.is_empty()).take(MAX_ITEMS).collect())
}

/// Claude Code's `TodoWrite` input.
pub fn from_claude_todos(input: &Value) -> Option<PlanOp> {
    Some(PlanOp::Replace { items: todos(&input["todos"], "content", Some("activeForm"))?, explanation: None, source: "claude:TodoWrite" })
}

fn proposal(text: &Value) -> Option<String> {
    text.as_str().map(|p| clip(p, MAX_PROPOSAL)).filter(|p| !p.is_empty())
}

/// Claude Code's `ExitPlanMode` input: the plan to approve.
pub fn from_claude_plan(input: &Value) -> Option<PlanOp> {
    Some(PlanOp::Propose { text: proposal(&input["plan"])?, source: "claude:ExitPlanMode" })
}

/// Codex's `turn/plan/updated` params.
pub fn from_codex_app(params: &Value) -> Option<PlanOp> {
    let explanation = params["explanation"].as_str().map(|e| clip(e, MAX_TEXT)).filter(|e| !e.is_empty());
    Some(PlanOp::Replace { items: todos(&params["plan"], "step", None)?, explanation, source: "codex:turn/plan/updated" })
}

/// Codex's completed `plan` item (plan mode).
pub fn from_codex_plan_item(item: &Value) -> Option<PlanOp> {
    Some(PlanOp::Propose { text: proposal(&item["text"])?, source: "codex:plan" })
}

/// OpenCode's todo list: the `todowrite` tool's input, or a `todo.updated` event's properties.
pub fn from_opencode(v: &Value) -> Option<PlanOp> {
    Some(PlanOp::Replace { items: todos(&v["todos"], "content", None)?, explanation: None, source: "opencode:todo" })
}

/// A run's current plan. The daemon keeps one per run; each change is stored as a `plan` event whose
/// payload is the whole plan, so a client needs only the latest one.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Plan {
    pub items: Vec<Item>,
    pub explanation: Option<String>,
    pub proposal: Option<String>,
    pub source: Option<String>,
}

impl Plan {
    /// Rebuilds the plan from a stored `plan` event payload (after a daemon restart).
    pub fn from_payload(p: &Value) -> Plan {
        let items = p["items"].as_array().map(|a| a.iter().filter_map(|i| Some(Item {
            text: i["text"].as_str()?.to_string(), active: i["active"].as_str().map(str::to_string),
            status: status(i["status"].as_str()?)?.to_string() })).collect()).unwrap_or_default();
        let text = |k: &str| p[k].as_str().map(str::to_string);
        Plan { items, explanation: text("explanation"), proposal: text("proposal"), source: text("source") }
    }

    /// Applies one change; true when what the owner sees changed (and a `plan` event is due).
    pub fn apply(&mut self, op: PlanOp) -> bool {
        let before = (self.items.clone(), self.explanation.clone(), self.proposal.clone());
        match op {
            PlanOp::Replace { items, explanation, source } => { self.items = items; self.explanation = explanation; self.source = Some(source.into()); }
            PlanOp::Propose { text, source } => { self.proposal = Some(text); self.source = Some(source.into()); }
        }
        (self.items.clone(), self.explanation.clone(), self.proposal.clone()) != before
    }

    pub fn payload(&self) -> Value {
        let done = self.items.iter().filter(|i| i.status == "completed").count();
        let total = self.items.iter().filter(|i| i.status != "cancelled").count();
        let current = self.items.iter().find(|i| i.status == "in_progress").map(|i| i.active.clone().unwrap_or_else(|| i.text.clone()));
        json!({
            "items": self.items.iter().map(|i| json!({"text": i.text, "active": i.active, "status": i.status})).collect::<Vec<_>>(),
            "explanation": self.explanation, "proposal": self.proposal, "source": self.source,
            "done": done, "total": total, "current": current,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapters::{parse, Norm};

    /// Every plan change the real parser reads from one transcript, in order.
    fn plans(harness: &str, lines: &str) -> Vec<PlanOp> {
        lines.lines().filter(|l| !l.trim().is_empty())
            .flat_map(|l| parse(harness, "o", l))
            .filter_map(|n| if let Norm::Plan(op) = n { Some(op) } else { None })
            .collect()
    }

    /// The Codex app server's own messages in a recording kept as `{dir, line}`.
    fn codex_out(recording: &str) -> String {
        recording.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter(|r| r["dir"] == "out").filter_map(|r| r["line"].as_str().map(str::to_string)).collect::<Vec<_>>().join("\n")
    }

    fn steps(plan: &Plan) -> Vec<(String, String)> {
        plan.items.iter().map(|i| (i.text.clone(), i.status.clone())).collect()
    }

    fn counts(plan: &Plan) -> (Option<u64>, Option<u64>, Option<String>) {
        let p = plan.payload();
        (p["done"].as_u64(), p["total"].as_u64(), p["current"].as_str().map(str::to_string))
    }

    #[test]
    fn codex_turn_plan_updates_build_one_live_checklist() {
        // Only the app server's structured plan events, with synthetic thread and turn IDs.
        let ops = plans("codex-app", &codex_out(include_str!("../../fixtures/transcripts/codex-0.165.0-alpha.1.2-plan-tool-live.jsonl")));
        assert_eq!(ops.len(), 4, "one change per turn/plan/updated");
        let mut plan = Plan::default();
        assert!(plan.apply(ops[0].clone()));
        let want: Vec<(String, String)> = [("Create one.txt containing one", "in_progress"), ("Create two.txt containing two", "pending"), ("Create three.txt containing three", "pending")]
            .iter().map(|(t, s)| (t.to_string(), s.to_string())).collect();
        assert_eq!(steps(&plan), want);
        assert_eq!(counts(&plan), (Some(0), Some(3), Some("Create one.txt containing one".into())));
        for op in &ops[1..3] { assert!(plan.apply(op.clone())); }
        assert_eq!(counts(&plan), (Some(2), Some(3), Some("Create three.txt containing three".into())));
        assert!(plan.apply(ops[3].clone()));
        assert_eq!(counts(&plan), (Some(3), Some(3), None));
        assert!(!plan.apply(ops[3].clone()), "the same list again is not a change");
        // Round trip through the stored payload (a daemon restart).
        assert_eq!(Plan::from_payload(&plan.payload()).payload(), plan.payload());
    }

    #[test]
    fn codex_without_the_plan_tool_reports_no_plan() {
        // The same request on a thread without the plan tool: Codex has no plan tool and sends no
        // plan (only turn boundaries are retained).
        let recording = include_str!("../../fixtures/transcripts/codex-0.165.0-alpha.1.2-plan-tool-off-live.jsonl");
        assert!(plans("codex-app", &codex_out(recording)).is_empty());
    }

    #[test]
    fn codex_plan_mode_proposal_is_the_completed_plan_item() {
        let recording = codex_out(include_str!("../../fixtures/transcripts/codex-0.165.0-alpha.1.2-plan-mode-live.jsonl"));
        let ops = plans("codex-app", &recording);
        assert_eq!(ops.len(), 1, "the completed item only, never its streamed deltas");
        let item = recording.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .find(|m| m["method"] == "item/completed" && m["params"]["item"]["type"] == "plan").expect("a plan item");
        assert_eq!(ops[0], PlanOp::Propose { text: item["params"]["item"]["text"].as_str().unwrap().trim().to_string(), source: "codex:plan" });
        let mut plan = Plan::default();
        assert!(plan.apply(ops[0].clone()));
        assert!(plan.proposal.as_deref().unwrap().starts_with("# Add a greeting file"));
        assert!(plan.items.is_empty(), "a proposal is never split into steps");
    }

    #[test]
    fn opencode_todo_list_from_its_tool() {
        let ops = plans("opencode", include_str!("../../fixtures/transcripts/opencode-1.15.13-todowrite-mock.jsonl"));
        assert_eq!(ops.len(), 4, "{ops:?}");
        let mut plan = Plan::default();
        plan.apply(ops[0].clone());
        assert_eq!(counts(&plan), (Some(0), Some(3), Some("Create one.txt".into())));
        for op in ops { plan.apply(op); }
        assert_eq!(counts(&plan), (Some(3), Some(3), None));
    }

    #[test]
    fn claude_plan_mode_then_todo_write() {
        // The real Claude Code 2.1.311 CLI in plan mode with the fixture's todo-tools opt-in, on the repo's
        // synthetic Messages API (scripted model replies, no account): it writes its plan file, asks
        // to approve the plan (ExitPlanMode, the file's text in its input), then keeps its todo list.
        let recording = include_str!("../../fixtures/transcripts/claude-2.1.311-todowrite-plan-mock.jsonl");
        let init: Value = serde_json::from_str(recording.lines().next().unwrap()).unwrap();
        assert_eq!((init["claude_code_version"].as_str(), init["model"].as_str()), (Some("2.1.311"), Some("claude-haiku-5-5")));
        assert!(init["tools"].as_array().unwrap().iter().any(|t| t == "TodoWrite"), "the opt-in gives a current model TodoWrite");
        let ops = plans("claude", recording);
        assert_eq!(ops.len(), 5, "one proposal, then four lists: {ops:?}");
        let mut plan = Plan::default();
        let mut seen = Vec::new();
        for op in ops { assert!(plan.apply(op)); seen.push(counts(&plan)); }
        assert!(plan.proposal.as_deref().unwrap().starts_with("# Add a greeting"), "{:?}", plan.proposal);
        let want: Vec<(Option<u64>, Option<u64>, Option<String>)> = vec![(Some(0), Some(0), None), (Some(0), Some(3), Some("Creating greet.txt".into())),
            (Some(1), Some(3), Some("Creating notes.txt".into())), (Some(2), Some(3), Some("Reading greet.txt back".into())), (Some(3), Some(3), None)];
        assert_eq!(seen, want);
        // A sub-agent's own list (parent_tool_use_id set) is not the agent's plan.
        let mut sub: Value = serde_json::from_str(recording.lines().find(|l| l.contains("\"name\":\"TodoWrite\"")).unwrap()).unwrap();
        sub["parent_tool_use_id"] = json!("toolu_parent");
        assert!(plans("claude", &sub.to_string()).is_empty());
    }

    #[test]
    fn lists_and_words_are_bounded_and_unknown_statuses_dropped() {
        let long = "x".repeat(5000);
        let list: Vec<Value> = (0..200).map(|_| json!({"content": long, "status": "pending", "activeForm": long})).collect();
        let Some(PlanOp::Replace { items, .. }) = from_claude_todos(&json!({"todos": list})) else { panic!() };
        assert_eq!(items.len(), MAX_ITEMS);
        assert!(items[0].text.chars().count() <= MAX_TEXT && items[0].active.as_ref().unwrap().chars().count() <= MAX_TEXT);
        let Some(PlanOp::Replace { items, .. }) = from_opencode(&json!({"todos": [{"content": "a", "status": "done", "priority": "high"}, {"content": "b", "status": "cancelled", "priority": "low"}]})) else { panic!() };
        assert_eq!(items.iter().map(|i| i.status.as_str()).collect::<Vec<_>>(), ["cancelled"], "an unknown status is dropped, never guessed");
        let mut plan = Plan::default();
        plan.apply(PlanOp::Replace { items, explanation: None, source: "opencode:todo" });
        assert_eq!(plan.payload()["total"], 0, "a cancelled item does not count toward the total");
        let Some(PlanOp::Propose { text, .. }) = from_claude_plan(&json!({"plan": "y".repeat(40000)})) else { panic!() };
        assert!(text.chars().count() <= MAX_PROPOSAL);
        assert!(from_claude_plan(&json!({"plan": "  "})).is_none());
    }
}
