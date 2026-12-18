//! An agent's own question (Claude Code's AskUserQuestion, Codex's request_user_input), relayed
//! and answered for the owner. The owner's words, typed in the Overseer chat or in the agent's
//! chat, or a message Overseer sends on the owner's behalf, become the answer through the
//! harness's real answer path (the native request's typed reply), never a message queued behind
//! the open question. Mapping words to an option is deterministic: an option's number, ordinal or
//! exact label; words naming no option are a free-text answer where the harness takes one; words
//! naming more than one option are ambiguous, and the owner is asked once which.

use crate::daemon::Daemon;
use crate::server::NativeAuthority;
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::sync::Arc;

/// One question of an open native request, from its public projection.
#[derive(Clone, Debug)]
pub struct Question {
    pub text: String,
    pub header: String,
    pub options: Vec<(String, String)>,
    pub allow_other: bool,
}

/// An agent's open question: the native request the answer goes to.
#[derive(Clone, Debug)]
pub struct Open {
    pub run: String,
    pub key: String,
    pub revision: i64,
    pub title: String,
    pub questions: Vec<Question>,
    /// When the question arrived (ms): messages queued since then are for it.
    pub since: i64,
}

impl Open {
    pub fn card(&self) -> Value {
        json!({"kind": "needs", "need": "question", "state": "asked", "agent": self.run, "request": self.key, "revision": self.revision,
            "questions": self.questions.iter().map(|q| json!({"question": q.text, "header": q.header, "allow_other": q.allow_other,
                "options": q.options.iter().map(|(l, d)| json!({"label": l, "description": d})).collect::<Vec<_>>()})).collect::<Vec<_>>()})
    }

    /// The question in plain words, with its options numbered.
    pub fn relay(&self) -> String {
        let mut out = String::new();
        for (n, q) in self.questions.iter().enumerate() {
            if n > 0 {
                out.push_str("\n\n");
            }
            out.push_str(&format!("{} asks: {}", self.title, q.text));
            for (i, (label, description)) in q.options.iter().enumerate() {
                out.push_str(&format!(
                    "\n{}. {label}{}",
                    i + 1,
                    if description.is_empty() {
                        String::new()
                    } else {
                        format!(" — {description}")
                    }
                ));
            }
        }
        out.push_str("\n\nAnswer here in your own words, or with an option's number.");
        out
    }
}

/// What the owner's words say about a question's options.
#[derive(Debug, PartialEq, Eq)]
pub enum Mapped {
    /// Exactly one option (its index), and whether the words say more than naming it.
    Option(usize, bool),
    /// No option named: the words are the answer.
    Free,
    /// Several options named (their indexes).
    Ambiguous(Vec<usize>),
}

const ORDINALS: &[&[&str]] = &[
    &["first", "1st", "one"],
    &["second", "2nd", "two"],
    &["third", "3rd", "three"],
    &["fourth", "4th", "four"],
    &["fifth", "5th", "five"],
    &["sixth", "6th", "six"],
    &["seventh", "7th", "seven"],
    &["eighth", "8th", "eight"],
    &["ninth", "9th", "nine"],
    &["tenth", "10th", "ten"],
];
const BARE: &[&str] = &[
    "yes",
    "yes please",
    "ok",
    "okay",
    "sure",
    "go ahead",
    "do it",
    "no",
    "nope",
];

fn index_of(word: &str, count: usize) -> Option<usize> {
    let n = word
        .parse::<usize>()
        .ok()
        .filter(|n| *n >= 1)
        .map(|n| n - 1)
        .or_else(|| ORDINALS.iter().position(|w| w.contains(&word)))?;
    (n < count).then_some(n)
}

/// Deterministic: an option's number ("2", "option 2", "#2"), ordinal ("the first one", "second
/// option") or exact label. Bare yes/no with more than one option names none of them and is
/// ambiguous, not a guess.
pub fn map(words: &str, options: &[(String, String)]) -> Mapped {
    let p = super::needs::plain(&words.replace('#', " option "));
    let w: Vec<&str> = p.split(' ').filter(|s| !s.is_empty()).collect();
    let mut hits = std::collections::BTreeSet::new();
    let mut only_reference = false;
    // The whole answer is a number or an ordinal: "2", "first", "the second one", "option 3".
    let stripped: Vec<&str> = w
        .iter()
        .copied()
        .filter(|x| {
            !matches!(
                *x,
                "the"
                    | "one"
                    | "option"
                    | "number"
                    | "take"
                    | "pick"
                    | "choose"
                    | "go"
                    | "with"
                    | "please"
                    | "use"
            )
        })
        .collect();
    if let [x] = stripped.as_slice() {
        if let Some(i) = index_of(x, options.len()) {
            hits.insert(i);
            only_reference = true;
        }
    }
    if w.len() == 1 || (w.len() == 2 && w[0] == "option") {
        if let Some(i) = index_of(w[w.len() - 1], options.len()) {
            hits.insert(i);
            only_reference = true;
        }
    }
    for (k, x) in w.iter().enumerate() {
        let next = w.get(k + 1).copied();
        let prev = k.checked_sub(1).map(|j| w[j]);
        // "option 2", "number two", "option one"
        if matches!(prev, Some("option" | "number")) {
            if let Some(i) = index_of(x, options.len()) {
                hits.insert(i);
            }
        }
        // "the first one", "second option", "1st choice"
        if matches!(next, Some("one" | "option" | "choice"))
            && ORDINALS.iter().any(|o| o[..2].contains(x))
        {
            if let Some(i) = index_of(x, options.len()) {
                hits.insert(i);
            }
        }
    }
    for (i, (label, _)) in options.iter().enumerate() {
        let l = super::needs::plain(label);
        if l.is_empty() {
            continue;
        }
        if p == l {
            hits.insert(i);
            only_reference = true;
        } else if l.contains(' ') && format!(" {p} ").contains(&format!(" {l} ")) {
            hits.insert(i);
        }
    }
    match hits.len() {
        1 => Mapped::Option(*hits.iter().next().unwrap(), !only_reference),
        0 if options.len() > 1 && BARE.contains(&p.as_str()) => {
            Mapped::Ambiguous((0..options.len()).collect())
        }
        0 => Mapped::Free,
        _ => Mapped::Ambiguous(hits.into_iter().collect()),
    }
}

/// Text Overseer stores for an agent starts with its "from Overseer" preface; the answer is the words.
fn words(text: &str) -> &str {
    text.strip_prefix(super::session::FROM_OVERSEER)
        .unwrap_or(text)
        .trim()
}

impl Daemon {
    /// The agent's open question (the first pending native question request), if any.
    pub fn open_question(&self, run_id: &str) -> Option<Open> {
        let run = self.run(run_id).ok()?;
        let store = self.store.lock().unwrap();
        let all = crate::pending_requests::collection(&store, Some(run_id), true).ok()?;
        let p = all["requests"]
            .as_array()?
            .iter()
            .find(|p| p["family"] == "questions" && p["lifecycle"] == "pending")?
            .clone();
        let since: i64 = store
            .conn
            .query_row(
                "SELECT created_ms FROM native_pending_requests WHERE key=?1",
                [p["key"].as_str()?],
                |r| r.get(0),
            )
            .unwrap_or(0);
        drop(store);
        let fields = p["input"]["fields"].as_array()?;
        let questions = fields
            .iter()
            .map(|f| Question {
                text: f["label"].as_str().unwrap_or("").to_string(),
                header: f["header"].as_str().unwrap_or("").to_string(),
                options: f["options"]
                    .as_array()
                    .map(|o| {
                        o.iter()
                            .map(|o| {
                                (
                                    o["label"].as_str().unwrap_or("").to_string(),
                                    o["description"].as_str().unwrap_or("").to_string(),
                                )
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
                allow_other: f["allow_other"] == true,
            })
            .collect();
        Some(Open {
            run: p["run_id"].as_str().unwrap_or(run_id).to_string(),
            key: p["key"].as_str()?.to_string(),
            revision: p["revision"].as_i64()?,
            title: run.title,
            questions,
            since,
        })
    }

    /// Answers the open question with the owner's words through the harness's own answer path.
    /// Returns the one-line confirmation ("Told X: option 1 (Build now)"). An ambiguous answer is
    /// an error that names the options, so the owner is asked which; nothing is sent then.
    pub(crate) fn answer_question_with(
        self: &Arc<Self>,
        open: &Open,
        text: &str,
        authority: NativeAuthority,
    ) -> Result<String> {
        let text = words(text);
        if text.is_empty() {
            bail!("an answer needs words");
        }
        if open.questions.len() != 1 {
            bail!(
                "ambiguous: {} asks {} questions at once; answer them on its question card",
                open.title,
                open.questions.len()
            );
        }
        let q = &open.questions[0];
        let (answer, said) = match map(text, &q.options) {
            Mapped::Option(i, more) => {
                let label = &q.options[i].0;
                // The label leads, so the agent reads the option it asked about; the owner's
                // further words go with it, unchanged, where the harness takes free text.
                let answer = if more && q.allow_other {
                    format!("{label} — {text}")
                } else {
                    label.clone()
                };
                (answer, format!("option {} ({label})", i + 1))
            }
            Mapped::Free if q.allow_other || q.options.is_empty() => (
                text.to_string(),
                format!("\"{}\"", text.chars().take(160).collect::<String>()),
            ),
            Mapped::Free | Mapped::Ambiguous(_) => {
                let list = q
                    .options
                    .iter()
                    .enumerate()
                    .map(|(i, (l, _))| format!("{}. {l}", i + 1))
                    .collect::<Vec<_>>()
                    .join("; ");
                bail!(
                    "ambiguous: {} asks \"{}\" — which one: {list}?",
                    open.title,
                    q.text
                );
            }
        };
        let params = json!({"run_id": open.run, "request_key": open.key, "revision": open.revision,
            "answer": {"kind": "questions", "answers": {"field-0": [answer]}}});
        let result = crate::server::with_native_authority(authority, || {
            crate::pending_requests::answers::answer(self, &params)
        })?;
        match result["delivery"].as_str() {
            Some("written") => {
                self.watch_question_ack(open);
                Ok(format!("Told {}: {said}", open.title))
            }
            Some("not_written") => Err(anyhow!(
                "{}'s answer was not sent; its question is still open",
                open.title
            )),
            _ => Err(anyhow!(
                "{}'s answer delivery is uncertain; check its question card",
                open.title
            )),
        }
    }

    /// The harness's own acknowledgement: the request resolves natively (Claude reports the tool's
    /// result, Codex settles the request). Not within a few seconds: the owner is told, once.
    fn watch_question_ack(self: &Arc<Self>, open: &Open) {
        let d = self.clone();
        let open = open.clone();
        std::thread::spawn(move || {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(8);
            while std::time::Instant::now() < deadline {
                std::thread::sleep(std::time::Duration::from_millis(200));
                let store = d.store.lock().unwrap();
                let lifecycle = crate::pending_requests::collection(&store, Some(&open.run), true)
                    .ok()
                    .and_then(|all| {
                        all["requests"].as_array().and_then(|r| {
                            r.iter()
                                .find(|p| p["key"] == open.key.as_str())
                                .map(|p| p["lifecycle"].as_str().unwrap_or("").to_string())
                        })
                    });
                drop(store);
                match lifecycle.as_deref() {
                    Some("answered_awaiting_native" | "claimed") => continue,
                    _ => return,
                }
            }
            if let Ok(session) = d.overseer_session() {
                let sid = session["id"].as_str().unwrap_or_default().to_string();
                let _ = d.append_session_message(&sid, "overseer", None, &format!("{} has not acknowledged the answer to its question yet. Its question card shows where it stands.", open.title),
                    Some(&json!({"kind": "needs", "need": "question", "state": "unacknowledged", "agent": open.run, "request": open.key})));
            }
        });
    }

    /// The owner's own words for an agent's question (its chat's composer, the Overseer chat).
    pub fn answer_question_as_owner(
        self: &Arc<Self>,
        run_id: &str,
        text: &str,
    ) -> Result<Option<String>> {
        let Some(open) = self.open_question(run_id) else {
            return Ok(None);
        };
        let authority = crate::server::native_authority().unwrap_or(NativeAuthority::LocalOwner);
        self.answer_question_with(&open, text, authority).map(Some)
    }

    /// A message Overseer sends for the owner: the answer to the agent's open question.
    pub fn answer_question_for_owner(
        self: &Arc<Self>,
        run_id: &str,
        text: &str,
        proposal: &str,
    ) -> Result<Option<String>> {
        let Some(open) = self.open_question(run_id) else {
            return Ok(None);
        };
        let authority = NativeAuthority::ConfirmedOverseer {
            request_key: open.key.clone(),
            revision: open.revision,
            proposal: proposal.to_string(),
            device: None,
        };
        self.answer_question_with(&open, text, authority).map(Some)
    }

    /// An option button on a relayed question card: the owner's answer, recorded in the
    /// conversation with the one-line confirmation.
    pub fn overseer_answer_question(
        self: &Arc<Self>,
        run_id: &str,
        request_key: &str,
        text: &str,
        surface: &str,
    ) -> Result<Value> {
        let open = self
            .open_question(run_id)
            .filter(|o| o.key == request_key)
            .ok_or_else(|| {
                crate::server::ProtoError::new("stale_request", "That question is no longer open")
            })?;
        let session = self.overseer_session()?;
        let sid = session["id"].as_str().unwrap_or_default().to_string();
        self.append_session_message(&sid, "owner", Some(surface), text, None)?;
        let (line, state) = match self.answer_question_as_owner(&open.run, text) {
            Ok(Some(told)) => (format!("{told}."), "answered"),
            Ok(None) => ("That question is no longer open.".to_string(), "gone"),
            Err(e) => (format!("That could not be answered: {e}"), "failed"),
        };
        let card = json!({"kind": "needs", "need": "question", "state": state, "agent": open.run, "request": open.key});
        let reply = self.append_session_message(&sid, "overseer", None, &line, Some(&card))?;
        Ok(json!({"handled": true, "reply": reply["text"], "card": card, "state": state}))
    }

    /// The question comes up by itself in the Overseer chat, once per request: which agent, the
    /// question and its options, in plain words.
    pub fn question_prompt(self: &Arc<Self>, run_id: &str) -> Result<()> {
        let gate = self.work_unit_gate(&format!("question-prompt:{run_id}"));
        let _guard = gate.lock().unwrap();
        let Some(open) = self.open_question(run_id) else {
            return Ok(());
        };
        let session = self.overseer_session()?;
        let sid = session["id"].as_str().unwrap_or_default().to_string();
        let mut card = open.card();
        let questions = card["questions"].to_string();
        let asked: bool = self.store.lock().unwrap().conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM overseer_messages WHERE session_id=?1
             AND json_extract(card,'$.need')='question' AND json_extract(card,'$.agent')=?2
             AND json_extract(card,'$.request')=?3 AND json_extract(card,'$.questions')=?4)",
            rusqlite::params![sid, open.run, open.key, questions], |r| r.get(0),
        )?;
        if asked {
            return Ok(());
        }
        card["by_itself"] = json!(true);
        self.append_session_message(&sid, "overseer", None, &open.relay(), Some(&card))?;
        Ok(())
    }

    /// The owner's words in the Overseer chat right after a relayed question are its answer.
    /// `None` when no relayed question is the latest thing said, or it is no longer open.
    pub fn question_reply(self: &Arc<Self>, session: &Value, words: &str) -> Option<(Open, Value)> {
        let last = session["messages"].as_array()?.last()?.clone();
        if last["card"]["need"] != "question" || last["card"]["state"] != "asked" {
            return None;
        }
        let open = self.open_question(last["card"]["agent"].as_str()?)?;
        if open.key.as_str() != last["card"]["request"].as_str()? || words.trim().is_empty() {
            return None;
        }
        Some((open, last))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn opts(labels: &[&str]) -> Vec<(String, String)> {
        labels
            .iter()
            .map(|l| (l.to_string(), String::new()))
            .collect()
    }

    #[test]
    fn numbers_ordinals_and_labels_name_one_option() {
        let o = opts(&["Build in foreground", "Skip the build", "Stop here"]);
        assert_eq!(map("1", &o), Mapped::Option(0, false));
        assert_eq!(map("option 2", &o), Mapped::Option(1, false));
        assert_eq!(map("#3", &o), Mapped::Option(2, false));
        assert_eq!(map("take the first one", &o), Mapped::Option(0, false));
        assert_eq!(map("the second option", &o), Mapped::Option(1, false));
        assert_eq!(map("Skip the build", &o), Mapped::Option(1, false));
        assert_eq!(
            map(
                "yes, take the first option. Build with make at low priority",
                &o
            ),
            Mapped::Option(0, true)
        );
        assert_eq!(
            map("skip the build, we test later", &o),
            Mapped::Option(1, true)
        );
    }

    #[test]
    fn words_naming_no_option_are_free_and_several_are_ambiguous() {
        let o = opts(&["Build in foreground", "Skip the build"]);
        assert_eq!(map("yes but don't push", &o), Mapped::Free);
        assert_eq!(
            map("first one or the second option, you pick", &o),
            Mapped::Ambiguous(vec![0, 1])
        );
        assert_eq!(
            map("yes", &o),
            Mapped::Ambiguous(vec![0, 1]),
            "a bare yes names no option"
        );
        assert_eq!(map("4", &o), Mapped::Free, "no fourth option");
        assert_eq!(
            map("run it 2 times", &o),
            Mapped::Free,
            "a number inside a sentence is not an option"
        );
        assert_eq!(map("yes", &opts(&["Go"])), Mapped::Free);
    }
}
