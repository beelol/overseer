//! Pending messages in Overseer chat. The turn lock serializes dispatch and account changes.
use crate::{server::ProtoError, store::Store};
use anyhow::Result;
use serde_json::{json, Value};

const ACTIVE_QUEUE: &str = "FROM overseer_pending p
    JOIN overseer_sessions s ON s.id = p.session_id
    WHERE s.archived_ms IS NULL ORDER BY p.rowid";

pub(super) fn pending_ids(store: &Store, session: &str) -> Result<Vec<Option<String>>> {
    let mut query = store
        .conn
        .prepare("SELECT message_id FROM overseer_pending WHERE session_id=?1 ORDER BY rowid")?;
    let ids = query.query_map([session], |row| row.get(0))?;
    Ok(ids.collect::<rusqlite::Result<_>>()?)
}

pub(crate) fn has_pending(store: &Store) -> Result<bool> {
    let sql = format!("SELECT EXISTS(SELECT 1 {ACTIVE_QUEUE})");
    Ok(store.conn.query_row(&sql, [], |row| row.get(0))?)
}

/// Check a fresh snapshot under TURN_START before claiming a background job.
/// The owner queue can outlive a turn or a daemon restart, even on an idle run.
pub(super) fn can_start_background_turn(session: &Value) -> bool {
    session["run_id"].is_string()
        && session["pending"] == 0
        && session["run_status"]
            .as_str()
            .is_some_and(|status| !crate::daemon::ACTIVE.contains(&status))
}

/// The client echoes what was shown at send time. Only the daemon selects the
/// route. An omitted guard keeps existing phone and voice clients compatible.
pub(super) fn check_destination(
    expected: &Value,
    account: Option<&str>,
    harness: Option<&str>,
    model: Option<&str>,
) -> Result<()> {
    let canonical = crate::adapters::canonical_harness;
    if expected["account"] != account.unwrap_or_default()
        || expected["harness"].as_str().map(canonical)
            != Some(canonical(harness.unwrap_or("claude")))
        || expected["model"] != model.unwrap_or_default()
    {
        return Err(ProtoError::new(
            "destination_changed",
            "The destination changed. Check the account and model before sending again.",
        )
        .into());
    }
    Ok(())
}

/// Agent routing follows queue ownership. Recheck the actual recipient after
/// resolving a handoff, before accepting words or interrupting a running turn.
pub(crate) fn check_agent(expected: Option<&Value>, run: &crate::store::Run) -> Result<()> {
    if let Some(route) = expected {
        check_destination(
            route,
            run.profile_id.as_deref(),
            Some(&run.harness),
            run.model.as_deref(),
        )?;
    }
    Ok(())
}

/// Confirm only a different provider/account. Bind the confirmation to the exact destination,
/// session and current queue so a later send, removal or edit invalidates it.
pub(crate) fn check_transfer(
    store: &Store,
    before: &Value,
    after: &Value,
    confirmed: Option<&str>,
) -> Result<()> {
    if after.is_null()
        || (before["account"] == after["account"] && before["harness"] == after["harness"])
    {
        return Ok(());
    }

    let sql = format!("SELECT s.id, p.message_id, p.text {ACTIVE_QUEUE}");
    let mut statement = store.conn.prepare(&sql)?;
    let mut rows = statement.query([])?;
    let route = json!([
        before["account"],
        before["harness"],
        after["account"],
        after["harness"]
    ]);
    let mut snapshot = blake3::Hasher::new();
    snapshot.update(&serde_json::to_vec(&route)?);
    let mut count = 0;
    while let Some(row) = rows.next()? {
        let session: String = row.get(0)?;
        let id: Option<String> = row.get(1)?;
        let text: String = row.get(2)?;
        snapshot.update(&serde_json::to_vec(&(session, id, text))?);
        count += 1;
    }

    let confirmation = snapshot.finalize().to_hex();
    if count == 0 || confirmed == Some(confirmation.as_str()) {
        return Ok(());
    }

    let data = json!({"count": count, "confirmation": confirmation.as_str()});
    Err(ProtoError::new(
        "confirm_pending_transfer",
        "Confirm the account change before moving queued messages.",
    )
    .with_data(data)
    .into())
}

fn require_owner() -> Result<()> {
    if !matches!(
        crate::server::native_authority(),
        Some(crate::server::NativeAuthority::LocalOwner)
    ) {
        anyhow::bail!("Only the local owner can change queued messages.");
    }
    Ok(())
}

fn edited_text(text: &str) -> Result<&str> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        anyhow::bail!("Enter a message or remove it from the queue.");
    }
    Ok(trimmed)
}

impl crate::daemon::Daemon {
    /// Update the transcript and waiting turn together. No edit is allowed after dispatch.
    pub fn change_pending_chat(
        &self,
        session: &str,
        message: &str,
        original: &str,
        action: &str,
        text: Option<&str>,
    ) -> Result<Value> {
        require_owner()?;
        let _guard = super::session::TURN_START
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let store = self.store.lock().unwrap();
        let transaction = store.conn.unchecked_transaction()?;
        let current: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM overseer_messages m
             JOIN overseer_sessions s ON s.id=m.session_id
             JOIN overseer_pending p ON p.session_id=s.id AND p.message_id=m.id
             WHERE s.id=?1 AND s.archived_ms IS NULL AND m.id=?2 AND m.text=?3
             AND m.source='owner' AND m.surface IN ('vscode','desktop'))",
            (session, message, original),
            |row| row.get(0),
        )?;
        if !current {
            anyhow::bail!("This message changed or left the queue. Check the conversation.");
        }
        match action {
            "edit" => {
                let revised = edited_text(text.unwrap_or_default())?;
                let count = transaction.execute(
                    "UPDATE overseer_pending SET text=?1 WHERE session_id=?2 AND message_id=?3 AND text=?4",
                    (revised, session, message, original),
                )?;
                if count != 1 {
                    anyhow::bail!("This message includes hidden content. Remove it and send a new message instead.");
                }
                transaction.execute(
                    "UPDATE overseer_messages SET text=?1 WHERE id=?2",
                    (crate::redact::redact(revised), message),
                )?;
            }
            "remove" => {
                transaction.execute(
                    "DELETE FROM overseer_pending WHERE session_id=?1 AND message_id=?2",
                    (session, message),
                )?;
                transaction.execute(
                    "DELETE FROM overseer_message_images WHERE message_id=?1",
                    [message],
                )?;
                transaction.execute("DELETE FROM overseer_messages WHERE id=?1", [message])?;
            }
            _ => anyhow::bail!("Choose Edit or Remove for this queued message."),
        }
        transaction.commit()?;
        drop(store);
        let changed = json!({"session": session, "message_id": message, "action": action});
        self.emit(
            None,
            None,
            "overseer_queue_changed",
            "owner",
            "exact",
            changed,
        )?;
        Ok(json!({"ok":true}))
    }

    /// Edit just the owner's words. Preserve position, paused state, model and attachments.
    pub fn edit_queued_message(
        &self,
        run_id: &str,
        id: i64,
        original: &str,
        text: &str,
    ) -> Result<Value> {
        require_owner()?;
        let revised = edited_text(text)?;
        let owner = self.queue_owner(run_id);
        let gate = self.work_unit_gate(&format!("queue:{owner}"));
        let _guard = gate.lock().unwrap();
        if self.queue_owner(run_id) != owner {
            anyhow::bail!("This queue moved to a different agent. Reopen it before editing.");
        }
        let run = self.run(&owner)?;
        let count = self.store.lock().unwrap().conn.execute(
            "UPDATE queued_messages SET text=?1
             WHERE run_id=?2 AND rowid=?3 AND text=?4 AND source='owner'
             AND delivered_ms IS NULL
             AND NOT EXISTS (SELECT 1 FROM agent_goal_queue WHERE queue_row=?3)",
            (revised, &owner, id, original),
        )?;
        if count != 1 {
            anyhow::bail!("This message changed or left the queue. Check the conversation.");
        }
        let changed = json!({"edited":id});
        self.emit(
            Some(&run.task_id),
            Some(&owner),
            "queue_changed",
            "owner",
            "exact",
            changed,
        )?;
        Ok(json!({"ok":true}))
    }
}
