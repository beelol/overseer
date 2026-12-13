//! The latest overlap per key and the paths its decision still covers.
use anyhow::Result;
use rusqlite::{params, Connection};
use std::collections::HashSet;

pub(super) struct Previous {
    pub id: String,
    pub key: String,
    pub kind: String,
    pub run_a: String,
    pub run_b: Option<String>,
    pub open: bool,
    pub paths: String,
}

impl Previous {
    pub fn for_run(conn: &Connection, run: &str) -> Result<Vec<Self>> {
        // Pick the latest row before filtering by state. A gone overlap ends all older decisions.
        let mut stmt = conn.prepare(
            "SELECT id, key, kind, run_a, run_b, state='open',
                    COALESCE(json_extract(resolution, '$.remaining_paths'), paths)
               FROM conflicts WHERE rowid IN (
                   SELECT MAX(rowid) FROM conflicts WHERE run_a=?1 OR run_b=?1 GROUP BY key
               ) AND state IN ('open', 'resolved', 'dismissed')",
        )?;
        let rows = stmt.query_map([run], |row| {
            Ok(Self {
                id: row.get(0)?,
                key: row.get(1)?,
                kind: row.get(2)?,
                run_a: row.get(3)?,
                run_b: row.get(4)?,
                open: row.get(5)?,
                paths: row.get(6)?,
            })
        })?;

        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    // Assign and sequence apply to files. Moving line numbers do not undo the decision.
    pub fn covers(&self, conn: &Connection, current: &[String]) -> Result<bool> {
        let covered: HashSet<String> = serde_json::from_str(&self.paths)?;
        if current.iter().any(|path| !covered.contains(path)) {
            return Ok(false);
        }

        // Preserve the original paths and outcome. A path that disappears can conflict again.
        if current.len() < covered.len() {
            let remaining = serde_json::to_string(current)?;
            conn.execute(
                "UPDATE conflicts SET resolution=json_set(resolution, '$.remaining_paths', json(?2))
                  WHERE id=?1",
                params![self.id, remaining],
            )?;
        }

        Ok(true)
    }
}
