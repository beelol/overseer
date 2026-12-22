//! What needs the owner, handled by conversation (AC-227): "handle what needs me" answers the
//! waiting item or asks the one question it needs, and "tell it yes" answers it, typed or spoken
//! the same way. The daemon does this with no model turn: it knows what waits (an agent's
//! permission request, a proposal of Overseer's), and the owner's words are the answer.

use crate::daemon::Daemon;
use anyhow::Result;
use serde_json::{json, Value};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ask {
    /// "Handle what needs me": answer it, or ask the one question it needs.
    Handle,
    /// "Tell it yes", "allow it".
    Yes,
    /// "Tell it no", "deny it".
    No,
    /// "Stop what it waits on": end the idle command an agent waits on (AC-337).
    Release,
}

const RELEASE: &[&str] = &[
    crate::stall::RELEASE, "stop what it s waiting on", "stop what it is waiting on", "stop the waiting command",
    "end the waiting command", "unblock it", "unstick it",
];

/// The words, lowercased, with only letters, digits and single spaces.
pub fn plain(words: &str) -> String {
    let lower = words.to_lowercase().replace(['’', '\''], " ");
    let mut out = String::new();
    for w in lower.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()) {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(w);
    }
    out
}

const HANDLE: &[&str] = &[
    "handle what needs me", "handle whatever needs me", "handle what needs you", "handle what needs my attention",
    "handle what s waiting", "handle whats waiting", "handle what is waiting", "handle what s waiting for me",
    "take care of what needs me", "deal with what needs me", "handle the needs you", "handle needs you",
    "handle it", "handle that", "what needs me", "what needs me now",
];
const YES: &[&str] = &[
    "tell it yes", "tell it to go ahead", "tell it go ahead", "tell it it can", "tell them yes", "allow it", "approve it",
    "let it", "let it do it", "let it do that", "yes allow it", "yes tell it yes", "say yes", "say yes to it",
];
const NO: &[&str] = &["tell it no", "tell them no", "deny it", "don t allow it", "dont allow it", "do not allow it", "say no", "no deny it", "reject it"];
/// A bare answer, which counts only right after the question Overseer asked about what needs you.
const BARE_YES: &[&str] = &["yes", "yes please", "allow", "go ahead", "do it", "approve", "sure", "ok", "okay"];
const BARE_NO: &[&str] = &["no", "deny", "reject", "no thanks"];

/// Whether the words ask Overseer to handle what needs the owner, or to answer it.
pub fn ask(words: &str) -> Option<Ask> {
    let mut p = plain(words);
    for lead in ["overseer ", "hey overseer ", "please ", "ok ", "okay ", "and "] {
        if let Some(rest) = p.strip_prefix(lead) {
            p = rest.to_string();
        }
    }
    for tail in [" please", " overseer", " for me", " now"] {
        if let Some(rest) = p.strip_suffix(tail) {
            p = rest.to_string();
        }
    }
    if HANDLE.contains(&p.as_str()) {
        return Some(Ask::Handle);
    }
    if YES.contains(&p.as_str()) {
        return Some(Ask::Yes);
    }
    if NO.contains(&p.as_str()) {
        return Some(Ask::No);
    }
    if RELEASE.contains(&p.as_str()) {
        return Some(Ask::Release);
    }
    None
}

/// An agent's permission request that waits for the owner.
#[derive(Clone, Debug)]
pub struct Waiting {
    pub run: String,
    pub request: String,
    pub revision: Option<i64>,
    pub title: String,
    /// What it wants, in a few words ("change page.md", "run npm test").
    pub what: String,
}

/// What it wants, said in a few words.
pub fn summarize(att: &Value) -> String {
    if att["typed_native"] == true {
        let tool = att["native_tool"].as_str().filter(|t| !t.is_empty() && att["tool"] == "Native tool request");
        if let Some(target) = att["target"].as_str() {
            let target: String = target.chars().take(200).collect();
            return match tool { Some(t) => format!("use {t} on {target}"), None => format!("run {target}") };
        }
        if let Some(t) = tool { return format!("use {t}"); }
    }
    let tool = att["tool"].as_str().unwrap_or("do something");
    let input = &att["input"];
    let detail = input["command"].as_str().or(input["file_path"].as_str()).or(input["path"].as_str()).map(|s| s.to_string());
    match (tool, detail) {
        ("Bash" | "bash" | "shell" | "exec_command" | "command", Some(c)) => format!("run {}", c.chars().take(80).collect::<String>()),
        ("Edit" | "Write" | "edit" | "write" | "apply_patch", Some(p)) => format!("change {}", p.rsplit('/').next().unwrap_or(&p)),
        (t, Some(x)) => format!("use {t} on {}", x.rsplit('/').next().unwrap_or(&x).chars().take(80).collect::<String>()),
        (t, None) => format!("use {t}"),
    }
}

impl Daemon {
    /// The permission requests waiting for the owner, oldest agent first.
    pub fn needs_waiting(&self) -> Vec<Waiting> {
        let runs = self.store.lock().unwrap().runs().unwrap_or_default();
        let mut out: Vec<(i64, Waiting)> = runs
            .into_iter()
            .filter(|r| r.parent_run_id.is_none() && r.status == "waiting_for_user" && self.run_role(&r.id) != "overseer")
            .filter_map(|r| {
                let att = r.attention.clone().filter(|a| a["kind"] == "permission")?;
                Some((r.created_ms, Waiting { run: r.id.clone(), request: att["request_id"].as_str().unwrap_or("").to_string(), revision: att["revision"].as_i64(), title: r.title.clone(), what: summarize(&att) }))
            })
            .collect();
        out.sort_by_key(|(t, _)| *t);
        out.into_iter().map(|(_, w)| w).collect()
    }

    /// A request the agent's harness made that Overseer could not answer and declined (AC-337):
    /// said once in the Overseer chat, with what to do, so it never passes unseen.
    pub fn needs_declined(self: &Arc<Self>, run_id: &str, payload: &Value) -> Result<()> {
        let gate = self.work_unit_gate(&format!("needs-declined:{run_id}"));
        let _guard = gate.lock().unwrap();
        let Ok(run) = self.run(run_id) else { return Ok(()) };
        if run.parent_run_id.is_some() || self.run_role(run_id) == "overseer" {
            return Ok(());
        }
        let session = self.overseer_session()?;
        let sid = session["id"].as_str().unwrap_or_default().to_string();
        let request = &payload["declined_request"];
        let text = format!("{}: {}", run.title, payload["text"].as_str().unwrap_or("a request could not be answered."));
        // Once per request and explanation, including after a refresh.
        let told: bool = self.store.lock().unwrap().conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM overseer_messages WHERE session_id=?1
             AND json_extract(card,'$.need')='declined' AND json_extract(card,'$.agent')=?2
             AND json_extract(card,'$.request')=?3 AND text=?4)",
            rusqlite::params![sid, run_id, request.as_str(), text], |r| r.get(0),
        )?;
        if !told {
            self.append_session_message(&sid, "overseer", None, &text, Some(&json!({"kind": "needs", "need": "declined", "state": "told", "agent": run_id, "request": request, "reason_code": payload["reason_code"], "by_itself": true})))?;
        }
        Ok(())
    }

    /// The agents that wait on something Overseer cannot answer (AC-337): run, title, attention.
    pub fn needs_blocked(&self) -> Vec<(String, String, Value)> {
        let runs = self.store.lock().unwrap().runs().unwrap_or_default();
        let mut out: Vec<(i64, (String, String, Value))> = runs.into_iter()
            .filter(|r| r.parent_run_id.is_none() && r.status == "waiting_for_user" && self.run_role(&r.id) != "overseer")
            .filter_map(|r| { let att = r.attention.clone().filter(|a| a["kind"] == "blocked")?; Some((r.created_ms, (r.id.clone(), r.title.clone(), att))) })
            .collect();
        out.sort_by_key(|(t, _)| *t);
        out.into_iter().map(|(_, b)| b).collect()
    }

    /// The owner's words about what needs them, typed or spoken: handled here with no model turn.
    /// `None` when the words are not about that (they go to Overseer as usual). Voice Mode answers
    /// a permission itself (with its toast and window, AC-171) and passes `answer: false`.
    pub fn needs_handle(self: &Arc<Self>, words: &str, surface: &str, owner_text: Option<&str>, answer: bool) -> Result<Option<Value>> {
        let session = self.overseer_session()?;
        let sid = session["id"].as_str().unwrap_or_default().to_string();
        let p = plain(words);
        // A bare yes or no right after the question about what needs you answers that question.
        let pending_question: Option<String> = session["messages"].as_array().and_then(|m| m.last()).filter(|m| m["card"]["kind"] == "needs" && m["card"]["state"] == "asked").and_then(|m| m["card"]["proposal"].as_str().map(str::to_string));
        let bare = if BARE_YES.contains(&p.as_str()) { Some(true) } else if BARE_NO.contains(&p.as_str()) { Some(false) } else { None };
        if let (Some(yes), Some(proposal)) = (bare, pending_question.clone()) {
            let open = session["proposals"].as_array().is_some_and(|ps| ps.iter().any(|x| x["id"] == proposal.as_str()));
            if open {
                let owner = self.append_session_message(&sid, "owner", Some(surface), owner_text.unwrap_or(words), None)?;
                let r = self.overseer_answer(&proposal, yes, surface, "owner");
                let text = match &r {
                    Ok(r) => r["result"].as_str().unwrap_or("Done.").to_string(),
                    Err(e) => format!("That could not be done: {e}"),
                };
                let reply = self.append_session_message(&sid, "overseer", None, &text, Some(&json!({"kind": "needs", "state": if yes { "allowed" } else { "denied" }, "proposal": proposal})))?;
                return Ok(Some(json!({"message": owner, "handled": true, "reply": reply["text"], "queued": false})));
            }
        }
        // The owner's words right after a relayed question are its answer (an option's number,
        // ordinal or label, or free text); several options named asks once which.
        if let Some((open, _)) = self.question_reply(&session, words) {
            let owner = self.append_session_message(&sid, "owner", Some(surface), owner_text.unwrap_or(words), None)?;
            let (text, card) = match self.answer_question_as_owner(&open.run, words) {
                Ok(Some(told)) => (format!("{told}."), json!({"kind": "needs", "need": "question", "state": "answered", "agent": open.run, "request": open.key})),
                Ok(None) => ("That question is no longer open.".to_string(), json!({"kind": "needs", "need": "question", "state": "gone", "agent": open.run, "request": open.key})),
                Err(e) if e.to_string().starts_with("ambiguous: ") => {
                    let mut card = open.card();
                    card["state"] = json!("asked");
                    card["which"] = json!(true);
                    (e.to_string().trim_start_matches("ambiguous: ").to_string(), card)
                }
                Err(e) => (format!("That could not be answered: {e}"), json!({"kind": "needs", "need": "question", "state": "failed", "agent": open.run, "request": open.key})),
            };
            let reply = self.append_session_message(&sid, "overseer", None, &text, Some(&card))?;
            return Ok(Some(json!({"message": owner, "handled": true, "reply": reply["text"], "card": card, "queued": false})));
        }
        let Some(ask) = ask(words) else { return Ok(None) };
        self.needs_command(words, surface, owner_text, answer, ask).map(Some)
    }

    /// A draft addressed to Overseer cannot implicitly approve a proposal
    /// that arrived while the owner was typing. Its buttons name the proposal.
    pub(super) fn guarded_command(&self, words: &str) -> Result<Option<Ask>> {
        let p = plain(words);
        if BARE_YES.contains(&p.as_str()) || BARE_NO.contains(&p.as_str()) {
            let session = self.overseer_session()?;
            if let Some(last) = session["messages"].as_array().and_then(|messages| messages.last()) {
                let card = &last["card"];
                if card["kind"] == "needs" && card["state"] == "asked" && card["proposal"].is_string() {
                    anyhow::bail!("Use the proposal buttons to answer this request.");
                }
            }
        }
        Ok(ask(words))
    }

    /// Explicit commands such as "allow it", separate from implicit replies.
    pub(super) fn needs_command(self: &Arc<Self>, words: &str, surface: &str, owner_text: Option<&str>, answer: bool, ask: Ask) -> Result<Value> {
        let session = self.overseer_session()?;
        let sid = session["id"].as_str().unwrap_or_default().to_string();
        let owner = self.append_session_message(&sid, "owner", Some(surface), owner_text.unwrap_or(words), None)?;
        let waiting = self.needs_waiting();
        // Synthetic seam after capture, with no Store/authority/process lock.
        if let [w] = waiting.as_slice() {
            crate::pending_requests::answers::hold("needs_captured", &w.request)?;
            let store = self.store.lock().unwrap();
            let current = store.run(&w.run)?.and_then(|run|run.attention);
            if !current.as_ref().is_some_and(|a|a["kind"] == "permission"
                && a["request_id"].as_str() == Some(w.request.as_str())
                && (a["typed_native"] != true || a["revision"].as_i64() == w.revision)) {
                return Err(crate::server::ProtoError::new("stale_request", "The captured Needs question changed; read it again").into());
            }
        }
        let open: Vec<Value> = session["proposals"].as_array().cloned().unwrap_or_default().into_iter().filter(|x| x["state"] == "open").collect();
        // An agent that waits on something Overseer cannot answer (AC-337): said with what to do,
        // and "stop what it waits on" ends the idle command.
        let blocked = self.needs_blocked();
        if ask == Ask::Release || (ask == Ask::Handle && waiting.is_empty() && open.is_empty() && !blocked.is_empty()) {
            let (text, card) = match (ask, blocked.as_slice()) {
                (Ask::Release, [(run, title, _)]) => match self.release_waiting(run) {
                    Ok(r) => (format!("Ended `{}` for {title}; it goes on.", r["what"].as_str().unwrap_or("the waiting command")), json!({"kind": "needs", "need": "blocked", "state": "released", "agent": run})),
                    Err(e) => (format!("That could not be done: {e}"), json!({"kind": "needs", "need": "blocked", "state": "failed", "agent": run})),
                },
                (Ask::Release, []) => ("Nothing is waiting on a command right now.".to_string(), json!({"kind": "needs", "state": "nothing"})),
                (Ask::Release, many) => {
                    let names: Vec<&str> = many.iter().map(|(_, t, _)| t.as_str()).collect();
                    (format!("{} agents wait on a command. Which one: {}? Stop it in its chat.", many.len(), names.join(", ")), json!({"kind": "needs", "need": "blocked", "state": "which", "agents": many.iter().map(|(r, _, _)| r.clone()).collect::<Vec<_>>()}))
                }
                (_, [(run, title, att), ..]) => (format!("{title}: {}", att["message"].as_str().unwrap_or("it waits on something.")), json!({"kind": "needs", "need": "blocked", "state": "told", "agent": run, "request": att["request_id"]})),
                (_, []) => ("Nothing needs you right now.".to_string(), json!({"kind": "needs", "state": "nothing"})),
            };
            let reply = self.append_session_message(&sid, "overseer", None, &text, Some(&card))?;
            return Ok(json!({"message": owner, "handled": true, "reply": reply["text"], "card": card, "queued": false}));
        }
        let (text, card) = match (ask, waiting.as_slice()) {
            (Ask::Handle, [w]) => {
                // The one question it needs: allow it? A proposal waits for the owner's yes.
                let _ = self.overseer_set_cause(if surface == "voice" { "voice" } else { "owner" });
                // The question that came up by itself (AC-230) is the same one: asked again, not
                // proposed twice.
                let already = open.iter().find(|x| x["actions"].as_array().is_some_and(|a| a.iter().any(|y| y["action"] == "permission" && y["agent"] == w.run.as_str() && y["request"] == w.request.as_str() && (w.revision.is_none() || y["revision"].as_i64() == w.revision)))).and_then(|x| x["id"].as_str().map(str::to_string));
                let proposal = if already.is_some() {
                    already
                } else if answer {
                    self.overseer_propose_expected_permission(w,true)?["proposal"].as_str().map(str::to_string)
                } else {
                    None
                };
                (format!("{} wants to {}. Allow it?", w.title, w.what), json!({"kind": "needs", "state": "asked", "agent": w.run, "proposal": proposal}))
            }
            (Ask::Yes | Ask::No, [w]) => {
                let allow = ask == Ask::Yes;
                if answer {
                    let result = if w.revision.is_some() {
                        self.overseer_propose_expected_permission(w,allow)
                            .and_then(|p| self.overseer_answer(p["proposal"].as_str().unwrap_or(""), true, surface, "owner"))
                    } else { self.answer_permission(&w.run, &w.request, allow, "Denied by the owner through Overseer") };
                    match result {
                        Ok(r) if w.revision.is_some() => (r["result"].as_str().unwrap_or("The native answer could not be confirmed.").to_string(), json!({"kind":"needs","state":"answered","agent":w.run})),
                        Ok(_) => (format!("{} {} to {}.", if allow { "Allowed" } else { "Denied" }, w.title, w.what), json!({"kind": "needs", "state": if allow { "allowed" } else { "denied" }, "agent": w.run})),
                        Err(e) => (format!("That could not be answered: {e}"), json!({"kind": "needs", "state": "failed", "agent": w.run})),
                    }
                } else {
                    (format!("{} {} to {}.", if allow { "Allowing" } else { "Denying" }, w.title, w.what), json!({"kind": "needs", "state": if allow { "allowed" } else { "denied" }, "agent": w.run}))
                }
            }
            (_, []) if open.len() == 1 => {
                let lines = open[0]["lines"].as_array().map(|l| l.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join("; ")).unwrap_or_default();
                let id = open[0]["id"].as_str().unwrap_or("").to_string();
                match ask {
                    Ask::Handle => (format!("Overseer's proposal waits for your yes: {lines}. Say yes to go ahead."), json!({"kind": "needs", "state": "asked", "proposal": id})),
                    _ => {
                        let yes = ask == Ask::Yes;
                        let r = self.overseer_answer(&id, yes, surface, "owner");
                        let text = match &r { Ok(r) => r["result"].as_str().unwrap_or("Done.").to_string(), Err(e) => format!("That could not be done: {e}") };
                        (text, json!({"kind": "needs", "state": if yes { "allowed" } else { "denied" }, "proposal": id}))
                    }
                }
            }
            (_, []) => ("Nothing needs you right now.".to_string(), json!({"kind": "needs", "state": "nothing"})),
            (_, many) => {
                let names: Vec<String> = many.iter().map(|w| w.title.clone()).collect();
                let list = match names.len() { 2 => format!("{} or {}", names[0], names[1]), _ => format!("{}, or {}", names[..names.len() - 1].join(", "), names[names.len() - 1]) };
                (format!("{} agents are waiting for your permission. Which one: {list}?", many.len()), json!({"kind": "needs", "state": "which", "agents": many.iter().map(|w| w.run.clone()).collect::<Vec<_>>()}))
            }
        };
        let reply = self.append_session_message(&sid, "overseer", None, &text, Some(&card))?;
        Ok(json!({"message": owner, "handled": true, "reply": reply["text"], "card": card, "queued": false}))
    }
}

impl Daemon {
    /// What an agent waits on, said by itself the moment it waits, by the one bubbling rule
    /// (bubbling.rs): a question or a block is relayed into Overseer's chat for a
    /// task Overseer started or one the owner asked about; a permission's Notice is its card there
    /// (the extension draws it with Allow once / Deny), so the daemon adds nothing for it. Voice
    /// Mode reads a waiting permission out. Once per request.
    pub fn needs_prompt(self: &Arc<Self>, run_id: &str) -> Result<()> {
        let gate = self.work_unit_gate(&format!("needs-prompt:{run_id}"));
        let _guard = gate.lock().unwrap();
        let Ok(run) = self.run(run_id) else { return Ok(()) };
        if run.parent_run_id.is_some() || self.run_role(run_id) == "overseer" || run.status != "waiting_for_user" {
            return Ok(());
        }
        // An agent's own question (AskUserQuestion, request_user_input) is relayed with its
        // options; the owner answers in their own words. Only where a question reaches Overseer's
        // chat (bubbling.rs: a task Overseer started, or one the owner asked it about).
        if run.attention.as_ref().is_some_and(|a| a["kind"] == "native_request") {
            if !self.bubbles_to_overseer(&run, "question", &self.overseer_session()?) {
                return Ok(());
            }
            return self.question_prompt(run_id);
        }
        // It waits on something Overseer cannot answer (AC-337): said once, with what to do, by
        // the same rule as a question.
        if let Some(att) = run.attention.clone().filter(|a| a["kind"] == "blocked") {
            let session = self.overseer_session()?;
            if !self.bubbles_to_overseer(&run, "question", &session) {
                return Ok(());
            }
            let sid = session["id"].as_str().unwrap_or_default().to_string();
            let text = format!("{} needs you: {}", run.title, att["message"].as_str().unwrap_or("it waits on something."));
            let told: bool = self.store.lock().unwrap().conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM overseer_messages WHERE session_id=?1
                 AND json_extract(card,'$.need')='blocked' AND json_extract(card,'$.agent')=?2
                 AND json_extract(card,'$.request')=?3 AND text=?4)",
                rusqlite::params![sid, run_id, att["request_id"].as_str(), text], |r| r.get(0),
            )?;
            if !told {
                self.append_session_message(&sid, "overseer", None, &text, Some(&json!({"kind": "needs", "need": "blocked", "state": "told", "agent": run_id, "request": att["request_id"], "by_itself": true})))?;
            }
            return Ok(());
        }
        let Some(att) = run.attention.clone().filter(|a| a["kind"] == "permission") else { return Ok(()) };
        let request = att["request_id"].as_str().unwrap_or("").to_string();
        // The run's mode or Overseer's level Auto covers it: the daemon answers it, so the owner
        // is not asked a question that is already settled.
        if self.answer_covered_permission(run_id) {
            return Ok(());
        }
        // Answered meanwhile by another path (the tail's own Auto answer, another surface).
        let still = self.run(run_id).ok().filter(|r| r.status == "waiting_for_user").and_then(|r| r.attention)
            .is_some_and(|a| a["kind"] == "permission" && a["request_id"].as_str() == Some(request.as_str()) && a["lifecycle"] != "claimed");
        if !still {
            return Ok(());
        }
        // The permission's Notice is its card in Overseer's chat, with Allow once / Deny, where the
        // rule lets it bubble: the daemon adds no line or proposal of its own.
        // Asking "handle what needs me" still puts it to the owner as a yes/no. Voice Mode reads it out.
        crate::voice::request::permission_waiting(self, run_id);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_words_that_handle_what_needs_the_owner() {
        assert_eq!(ask("Handle what needs me."), Some(Ask::Handle));
        assert_eq!(ask("Overseer, handle what needs me please"), Some(Ask::Handle));
        assert_eq!(ask("Tell it yes."), Some(Ask::Yes));
        assert_eq!(ask("allow it"), Some(Ask::Yes));
        assert_eq!(ask("Tell it no"), Some(Ask::No));
        assert_eq!(ask("Tell Phone to use the new wire format."), None);
        assert_eq!(ask("yes"), None, "a bare yes answers only the question just asked");
        assert_eq!(ask("what is everyone doing?"), None);
    }
}
