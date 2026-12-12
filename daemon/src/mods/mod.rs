//! Optional text bundles. This module never loads or executes mod code.
pub mod bindings;
pub mod build;
pub mod pnpm;
pub mod builtin;
pub mod catalog;
pub mod delivery;
pub mod experiment;
pub mod github;
pub mod hooks;
pub mod library;
pub mod manifest;
pub mod sources;
pub(crate) mod transform;
pub(crate) mod trail;
// Private artifact lifetimes are captured from immutable turn authority. No
// RPC or adapter may execute a program until the later adapter gate qualifies.
#[allow(dead_code)]
pub(crate) mod references;
// The isolated program boundary is compiled into the daemon before any bundle
// may declare it. Public install/adapters remain gated by AC-271/272.
#[allow(dead_code)]
pub mod runner;
pub(crate) mod read;
pub(crate) mod skills;
pub mod pieces;
pub mod versions;
pub mod served;

use crate::{server::ProtoError, store::Store};
use anyhow::Result;

pub fn error(code: &'static str, message: impl Into<String>) -> anyhow::Error {
    ProtoError::new(code, message).into()
}
pub fn revision(store: &Store) -> Result<i64> {
    Ok(store
        .conn
        .query_row(
            "SELECT value FROM meta WHERE key='mods_revision'",
            [],
            |r| r.get::<_, String>(0),
        )?
        .parse()?)
}
pub fn advance(store: &Store) -> Result<i64> {
    let next = revision(store)? + 1;
    store.conn.execute(
        "UPDATE meta SET value=?1 WHERE key='mods_revision'",
        [next.to_string()],
    )?;
    Ok(next)
}
pub fn expect_revision(store: &Store, p: &serde_json::Value) -> Result<()> {
    let current = revision(store)?;
    if p["expected_revision"].as_i64() != Some(current) {
        return Err(ProtoError::new(
            "revision_conflict",
            "Mods changed; read current state and retry",
        )
        .with_data(serde_json::json!({"revision":current}))
        .into());
    }
    Ok(())
}
pub fn text<'a>(p: &'a serde_json::Value, key: &str) -> Result<&'a str> {
    p[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| error("invalid_mod", format!("missing {key}")))
}
