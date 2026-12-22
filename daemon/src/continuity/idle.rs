//! The quiet period belongs to the physical Ollama tag, across all local harnesses.
//! The same gate covers choosing a copy, reserving its actual tag and reclaiming it.
//! Never keep the store locked during a request to Ollama.

use super::{local, local_tags_in_use, now, settings, sys, Daemon, Pressure, ACTIVE};
use crate::store::Run;
use anyhow::Result;
use rusqlite::{params, Connection};
use serde_json::json;
use std::collections::BTreeSet;
use std::sync::Mutex;

pub(super) static GATE: Mutex<()> = Mutex::new(());

struct Idle {
    tag: String,
    task: String,
    run: String,
    expires: Option<String>,
}

pub(super) fn cancel(conn: &Connection, tag: &str) -> Result<()> {
    conn.execute("DELETE FROM local_idle WHERE tag=?1", [tag])?;
    Ok(())
}

fn under_pressure() -> bool {
    sys::memory().is_ok_and(|m| {
        m.pressure == Pressure::Critical
            || m.available < local::headroom(m.total, settings().pick_options(false).headroom)
    })
}

pub fn release_unused_model(d: &Daemon, run: &Run, rejected: bool) -> Result<()> {
    let Some(tag) = super::ollama_tag(run) else {
        return Ok(());
    };
    let _gate = GATE.lock().unwrap();
    crate::ollama_install::note_use();
    {
        let store = d.store.lock().unwrap();
        // A follow-up may already be starting on this very run ID.
        if !local::loaded_by_overseer(&store.conn).contains(&tag)
            || local_tags_in_use(&store.runs()?, "", ACTIVE).contains(&tag)
        {
            return Ok(());
        }
    }
    let Some(copy) = local::loaded()?.into_iter().find(|m| m.tag == tag) else {
        local::note_unloaded(&d.store.lock().unwrap().conn, &tag);
        return Ok(());
    };
    let item = Idle {
        tag,
        task: run.task_id.clone(),
        run: run.id.clone(),
        expires: copy.expires_at,
    };
    // A launch refused before acquiring this copy leaves the old idle record intact.
    let inserted = d.store.lock().unwrap().conn.execute(
        "INSERT OR IGNORE INTO local_idle(tag, task, run, since, expires) VALUES(?1,?2,?3,?4,?5)",
        params![item.tag, item.task, item.run, now(), item.expires],
    )?;
    if inserted == 0 {
        return Ok(());
    }
    if rejected || under_pressure() {
        let reason = if rejected {
            "the local launch was refused"
        } else {
            "memory is below the reserve"
        };
        unload(d, &item, reason)?;
    } else {
        // Refresh model availability without adding a message to any conversation.
        d.emit(None, None, "local_idle", "daemon", "exact", json!({}))?;
    }
    Ok(())
}

fn unload(d: &Daemon, item: &Idle, why: &str) -> Result<()> {
    let result = local::unload(&item.tag);
    if result.is_ok() {
        local::note_unloaded(&d.store.lock().unwrap().conn, &item.tag);
    } else {
        // Leave expiry to Ollama after an error. Avoid a stream of alerts on every tick.
        cancel(&d.store.lock().unwrap().conn, &item.tag)?;
    }
    d.emit(Some(&item.task), Some(&item.run), "local_load", "daemon", "exact",
        json!({"tag": item.tag, "unloaded": result.is_ok(), "why": why, "error": result.err().map(|e| e.to_string())}))?;
    Ok(())
}

fn due(conn: &Connection, before: i64) -> Result<Vec<Idle>> {
    let mut stmt = conn.prepare(
        "SELECT tag, task, run, expires FROM local_idle JOIN local_loads USING(tag) WHERE since <= ?1"
    )?;
    let rows = stmt.query_map([before], |r| {
        Ok(Idle {
            tag: r.get(0)?,
            task: r.get(1)?,
            run: r.get(2)?,
            expires: r.get(3)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

impl Idle {
    fn still_loaded(&self, loaded: &[local::Loaded]) -> bool {
        let Some(expires) = self.expires.as_deref().filter(|s| !s.trim().is_empty()) else {
            return false;
        };
        loaded
            .iter()
            .any(|m| m.tag == self.tag && m.expires_at.as_deref() == Some(expires))
    }
}

/// A different model may need this memory before the idle timer expires.
pub(super) fn reclaimable(
    d: &Daemon,
    loaded: &[local::Loaded],
    except: &str,
) -> Result<BTreeSet<String>> {
    let mut tags = BTreeSet::new();
    if loaded.is_empty() {
        return Ok(tags);
    }
    let store = d.store.lock().unwrap();
    let busy = local_tags_in_use(&store.runs()?, except, ACTIVE);
    for item in due(&store.conn, i64::MAX)? {
        if !busy.contains(&item.tag) && item.still_loaded(loaded) {
            tags.insert(item.tag);
        }
    }
    Ok(tags)
}

pub(super) fn maintain(d: &Daemon) -> Result<()> {
    let Ok(_gate) = GATE.try_lock() else {
        return Ok(());
    };
    let before = now().saturating_sub(crate::ollama_install::idle_ms());
    let pending = due(&d.store.lock().unwrap().conn, before)?;
    if !pending.is_empty() {
        let loaded = local::loaded()?;
        let busy = local_tags_in_use(&d.store.lock().unwrap().runs()?, "", ACTIVE);
        for item in pending {
            if busy.contains(&item.tag) {
                cancel(&d.store.lock().unwrap().conn, &item.tag)?;
            } else if item.still_loaded(&loaded) {
                unload(d, &item, "the last agent has been idle long enough")?;
            } else {
                // Leave eviction to Ollama if the copy changed or its renewal is unknown.
                local::note_unloaded(&d.store.lock().unwrap().conn, &item.tag);
            }
        }
    }
    crate::ollama_install::maintain(d);
    Ok(())
}
