//! Leaving a local model (a local model is always worse than an available cloud account, and is treated that way).
//!
//! An agent that Overseer moved to a local model (the connection was lost, or every allowed account
//! was at its usage limit) goes back to a cloud account by itself, with no question, once the
//! connection and that account's check (its service answers, it is signed in, it is not at its
//! limit) have held for a steady wait without a single failure. The first wait is 20 seconds. When
//! Overseer has to move the agent back to a local model within an hour of leaving it, the next wait
//! doubles, up to 10 minutes; after an hour on the cloud it is 20 seconds again.
//!
//! This module keeps the arithmetic and the clock; `handoff::way_back` decides and moves the agent.

use std::collections::HashMap;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Mutex;

/// The first steady wait.
pub const FIRST_WAIT_MS: i64 = 20_000;
/// The longest steady wait.
pub const MAX_WAIT_MS: i64 = 10 * 60_000;
/// A forced return to a local model within this long of leaving it doubles the next wait.
pub const LOOP_WINDOW_MS: i64 = 60 * 60_000;

/// The steady wait after Overseer moved the agent to a local model at `now`: doubled (up to
/// `MAX_WAIT_MS`) when it left a local model less than an hour before, the first wait otherwise.
pub fn next_wait(previous_ms: Option<i64>, left_local_ms: Option<i64>, now: i64) -> i64 {
    match (previous_ms, left_local_ms) {
        (Some(previous), Some(left)) if now - left < LOOP_WINDOW_MS => (previous.max(FIRST_WAIT_MS) * 2).min(MAX_WAIT_MS),
        _ => FIRST_WAIT_MS,
    }
}

/// How long the way back has held, per local run: since when it has been seen holding at every
/// look. One look that fails starts it again.
#[derive(Default)]
pub struct Steady {
    since: HashMap<String, i64>,
}

impl Steady {
    /// One look at a run: whether the way back holds now. Returns how long it has held.
    pub fn observe(&mut self, run: &str, holds: bool, now: i64) -> Option<i64> {
        if !holds {
            self.since.remove(run);
            return None;
        }
        let since = *self.since.entry(run.to_string()).or_insert(now);
        Some(now - since)
    }

    /// How long each watched run's way back has held at `now`.
    pub fn held(&self, now: i64) -> HashMap<String, i64> {
        self.since.iter().map(|(run, since)| (run.clone(), now - since)).collect()
    }

    pub fn forget(&mut self, run: &str) {
        self.since.remove(run);
    }

    pub fn keep_only(&mut self, runs: &[String]) {
        self.since.retain(|run, _| runs.contains(run));
    }
}

pub static STEADY: Mutex<Option<Steady>> = Mutex::new(None);

pub fn with_steady<R>(f: impl FnOnce(&mut Steady) -> R) -> R {
    let mut guard = STEADY.lock().unwrap_or_else(|e| e.into_inner());
    f(guard.get_or_insert_with(Steady::default))
}

/// The clock the steady wait is counted on. With a fixture network (the daemon's tests and the UI
/// scenarios) it is a simulated clock that stands still until a test moves it
/// (`continuity.test_clock`), so no count depends on how fast the machine is; otherwise it is
/// the wall clock.
static SIMULATED: AtomicI64 = AtomicI64::new(0);

pub fn simulated() -> bool {
    crate::test_hooks::is_set("OVERSEER_TEST_NET")
}

pub fn clock() -> i64 {
    if !simulated() {
        return crate::daemon::now();
    }
    let at = SIMULATED.load(Ordering::SeqCst);
    if at != 0 {
        return at;
    }
    let start = crate::daemon::now();
    match SIMULATED.compare_exchange(0, start, Ordering::SeqCst, Ordering::SeqCst) {
        Ok(_) => start,
        Err(now) => now,
    }
}

/// Moves the simulated clock on (tests only). Returns the new time.
pub fn advance(by_ms: i64) -> i64 {
    let at = clock();
    SIMULATED.store(at + by_ms.max(0), Ordering::SeqCst);
    at + by_ms.max(0)
}

pub fn ensure_table(conn: &rusqlite::Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS continuity_way_back(task_id TEXT PRIMARY KEY, wait_ms INTEGER NOT NULL, left_local_ms INTEGER);",
    )
}

/// The steady wait a task's local run waits for now.
pub fn wait_of(conn: &rusqlite::Connection, task: &str) -> i64 {
    conn.query_row("SELECT wait_ms FROM continuity_way_back WHERE task_id=?1", [task], |r| r.get(0)).unwrap_or(FIRST_WAIT_MS)
}

/// Every task's steady wait (tests).
pub fn waits(conn: &rusqlite::Connection) -> HashMap<String, i64> {
    let Ok(mut stmt) = conn.prepare("SELECT task_id, wait_ms FROM continuity_way_back") else { return HashMap::new() };
    stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map(|rows| rows.flatten().collect()).unwrap_or_default()
}

/// Overseer moved the task to a local model at `now`: its next steady wait.
pub fn went_local(conn: &rusqlite::Connection, task: &str, now: i64) -> rusqlite::Result<i64> {
    let row: Option<(i64, Option<i64>)> = conn
        .query_row("SELECT wait_ms, left_local_ms FROM continuity_way_back WHERE task_id=?1", [task], |r| Ok((r.get(0)?, r.get(1)?)))
        .ok();
    let wait = next_wait(row.map(|r| r.0), row.and_then(|r| r.1), now);
    conn.execute(
        "INSERT INTO continuity_way_back(task_id, wait_ms, left_local_ms) VALUES(?1, ?2, ?3)
         ON CONFLICT(task_id) DO UPDATE SET wait_ms=excluded.wait_ms",
        rusqlite::params![task, wait, row.and_then(|r| r.1)],
    )?;
    Ok(wait)
}

/// Overseer switched the task back to a cloud account at `now`.
pub fn left_local(conn: &rusqlite::Connection, task: &str, now: i64) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO continuity_way_back(task_id, wait_ms, left_local_ms) VALUES(?1, ?2, ?3)
         ON CONFLICT(task_id) DO UPDATE SET left_local_ms=excluded.left_local_ms",
        rusqlite::params![task, FIRST_WAIT_MS, now],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One simulated run of the way back: a look every second; `online(t)` says whether the
    /// connection and the account's check hold at second `t`. Returns the seconds at which the
    /// agent would switch (each switch starts the count again, as a new local run would).
    fn looks(seconds: i64, wait_ms: i64, online: impl Fn(i64) -> bool) -> Vec<i64> {
        let mut steady = Steady::default();
        let mut switches = Vec::new();
        for t in 0..=seconds {
            if steady.observe("local", online(t), t * 1000).is_some_and(|held| held >= wait_ms) {
                switches.push(t);
                steady.forget("local");
            }
        }
        switches
    }

    #[test]
    fn twenty_seconds_steady_switches_once() {
        assert_eq!(looks(25, FIRST_WAIT_MS, |_| true), vec![20]);
        assert_eq!(looks(19, FIRST_WAIT_MS, |_| true), Vec::<i64>::new());
    }

    #[test]
    fn a_failure_at_fifteen_seconds_starts_the_count_again() {
        // Holds from 0, fails at 15, holds again from 16: the switch is 20 seconds after 16.
        assert_eq!(looks(40, FIRST_WAIT_MS, |t| t != 15), vec![36]);
    }

    #[test]
    fn flapping_never_switches_and_the_wait_grows_after_each_forced_return() {
        // 5 s on, 5 s off, 30 times: no switch at any wait.
        let flapping = |t: i64| t < 300 && (t / 5) % 2 == 0;
        let mut wait = None;
        let mut left = None;
        let mut now = 0;
        let mut waits = Vec::new();
        for _ in 0..6 {
            // A forced return to the local model, within the hour of leaving it.
            let w = next_wait(wait, left, now);
            waits.push(w);
            wait = Some(w);
            assert!(looks(299, w, flapping).is_empty(), "no switch while flapping at a wait of {w} ms");
            // Then the connection holds: exactly one switch, after the steady wait.
            let switches = looks(300 + w / 1000 + 5, w, |t| t >= 300 || flapping(t));
            assert_eq!(switches, vec![300 + w / 1000], "one switch {w} ms after it holds");
            now += 300_000 + w;
            left = Some(now);
            now += 60_000; // forced back a minute later
        }
        assert_eq!(waits, vec![20_000, 40_000, 80_000, 160_000, 320_000, 600_000]);
    }

    #[test]
    fn the_wait_doubles_caps_at_ten_minutes_and_resets_after_an_hour() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        ensure_table(&conn).unwrap();
        let mut now = 1_000_000;
        assert_eq!(wait_of(&conn, "t"), FIRST_WAIT_MS);
        assert_eq!(went_local(&conn, "t", now).unwrap(), FIRST_WAIT_MS, "the first time");
        let mut seen = Vec::new();
        for _ in 0..7 {
            now += 30_000;
            left_local(&conn, "t", now).unwrap();
            now += 59 * 60_000; // forced back 59 minutes later: inside the hour
            seen.push(went_local(&conn, "t", now).unwrap());
        }
        assert_eq!(seen, vec![40_000, 80_000, 160_000, 320_000, 600_000, 600_000, 600_000]);
        assert_eq!(wait_of(&conn, "t"), MAX_WAIT_MS);
        // An hour steady on the cloud: the next forced return waits 20 seconds again.
        now += 30_000;
        left_local(&conn, "t", now).unwrap();
        now += LOOP_WINDOW_MS;
        assert_eq!(went_local(&conn, "t", now).unwrap(), FIRST_WAIT_MS);
        // Each task has its own.
        assert_eq!(wait_of(&conn, "other"), FIRST_WAIT_MS);
    }
}
