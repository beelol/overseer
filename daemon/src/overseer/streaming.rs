//! Overseer's reply as it is written. Claude Code's partial messages give the main agent's text deltas; the
//! run's tail gathers them here and publishes the words so far on a live channel
//! (`overseer.stream.subscribe`), at most about 20 times a second. Nothing here is stored: the
//! finished message arrives as Overseer's ordinary reply and replaces it, and words that never
//! become one (a failed or stopped turn) are cleared.

use crate::store::Store;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tokio::sync::broadcast;

/// At most one update per interval: about 20 a second.
pub const INTERVAL: Duration = Duration::from_millis(50);
/// What one reply may gather; a longer one waits for its finished message.
const MAX_BYTES: usize = 64 * 1024;

/// The streaming state of one run's tail (Overseer's own run only).
#[derive(Default)]
pub struct PartialReply {
    /// Whether the run is Overseer's own: looked up on the first delta.
    overseer: Option<bool>,
    run: String,
    /// The words of the current reply so far, as the harness wrote them.
    text: String,
    /// Which reply this is, unique across runs, turns and daemon restarts (a window keeps the
    /// ones it has seen end); a new one begins with the first words after an end.
    block: Option<u64>,
    /// The words last published for this reply (empty: none yet).
    sent: String,
    dirty: bool,
    last: Option<Instant>,
    /// Ends of replies to publish, in order.
    ends: Vec<Value>,
}

impl PartialReply {
    pub fn delta(&mut self, store: &Store, run_id: &str, text: &str) {
        let overseer = *self.overseer.get_or_insert_with(|| {
            store.conn.query_row("SELECT 1 FROM run_roles WHERE run_id=?1 AND role='overseer'", [run_id], |_| Ok(())).is_ok()
        });
        if !overseer || self.text.len() >= MAX_BYTES {
            return;
        }
        self.run = run_id.to_string();
        if self.block.is_none() {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let ms = crate::daemon::now().max(0) as u64;
            self.block = Some((ms << 8) | (NEXT.fetch_add(1, Ordering::Relaxed) & 0xff));
        }
        self.text.push_str(text);
        self.dirty = true;
    }

    /// A new text block of the same reply: kept apart from the one before, as Markdown would.
    pub fn block_start(&mut self) {
        if !self.text.is_empty() && !self.text.ends_with("\n\n") {
            self.text.push_str("\n\n");
        }
    }

    /// The finished message arrived: the streaming one gives way to it.
    pub fn finished(&mut self, run_id: &str) { self.end(run_id, "final"); }

    /// The turn ended without finished words for what streamed (failed, stopped).
    pub fn cleared(&mut self, run_id: &str) { self.end(run_id, "cleared"); }

    fn end(&mut self, run_id: &str, state: &str) {
        if self.overseer != Some(true) {
            return;
        }
        if !self.sent.is_empty() {
            self.ends.push(json!({"run_id": run_id, "block": self.block, "state": state}));
        }
        self.block = None;
        self.text.clear();
        self.sent.clear();
        self.dirty = false;
    }

    /// Sends what is due: ends at once, the words so far when the interval allows.
    pub fn publish(&mut self, tx: &broadcast::Sender<Value>) {
        for end in self.ends.drain(..) {
            let _ = tx.send(end);
        }
        if !self.dirty || self.last.is_some_and(|at| at.elapsed() < INTERVAL) {
            return;
        }
        self.dirty = false;
        let shown = shown(&self.text);
        if shown.is_empty() || shown == self.sent {
            return;
        }
        let _ = tx.send(json!({"run_id": self.run, "block": self.block, "state": "streaming", "text": shown}));
        self.sent = shown;
        self.last = Some(Instant::now());
    }
}

/// The part of an unfinished reply the owner may see: up to the last whole word (a secret or a
/// note is shown only once it is complete, so redaction can recognise it), never the fenced
/// overseer-actions block (a proposal, shown as its card), without notes meant for Overseer.
pub fn shown(text: &str) -> String {
    const FENCE: &str = "```overseer-actions";
    let mut t = text;
    if let Some(at) = t.find(FENCE) {
        t = &t[..at];
    }
    if let Some(at) = t.rfind("```") {
        if FENCE[3..].starts_with(&t[at + 3..]) {
            t = &t[..at];
        }
    }
    t = match t.rfind(char::is_whitespace) {
        Some(at) => &t[..at],
        None => "",
    };
    let t = t.trim_end();
    if t.trim_matches(|c: char| !c.is_alphanumeric() && c != '_') == super::session::NOT_FOR_OVERSEER {
        return String::new();
    }
    crate::redact::redact(&super::session::without_operator_notes(t))
}

/// A connection that asked for `overseer.stream.subscribe`: the live channel, never stored.
pub fn subscribe(daemon: &std::sync::Arc<crate::daemon::Daemon>, id: Value, tx: tokio::sync::mpsc::Sender<Value>) {
    let mut rx = daemon.partials.subscribe();
    tokio::spawn(async move {
        if tx.send(json!({"id": id, "result": {"subscribed": true}})).await.is_err() {
            return;
        }
        loop {
            match rx.recv().await {
                Ok(m) => {
                    if tx.send(json!({"method": "overseer_partial", "params": m})).await.is_err() {
                        break;
                    }
                }
                // A slow window misses some updates; the next one carries all the words so far.
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => break,
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::shown;

    #[test]
    fn shows_whole_words_without_the_actions_block() {
        assert_eq!(shown("Hello"), "");
        assert_eq!(shown("Hello wor"), "Hello");
        assert_eq!(shown("Two agents are working.\n\n```overseer"), "Two agents are working.");
        assert_eq!(shown("Done. ```overseer-actions\n[{\"action\":\"stop\"}] more"), "Done.");
        assert_eq!(shown("NOT_FOR_OVERSEER "), "");
        assert_eq!(shown("Use `cargo test` to "), "Use `cargo test` to");
    }
}
