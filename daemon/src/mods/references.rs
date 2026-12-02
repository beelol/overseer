//! Private references to owner-confirmed program artifacts.
//!
//! This boundary pins exact installed bytes to the immutable turn that selected
//! them. It grants no RPC and does not execute a program; AC-272 owns adapters.
use super::{
    error, library,
    manifest::{PermissionProfile, ProgramRecipe},
};
use crate::{
    daemon::{now, Daemon},
    store::Store,
};
use anyhow::Result;
use rusqlite::{params, OptionalExtension};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    os::unix::{
        fs::MetadataExt,
        io::{AsRawFd, FromRawFd},
    },
    path::PathBuf,
    sync::{atomic::AtomicBool, Arc, Weak},
};

pub(crate) mod supervisor;
pub(super) use super::runner::Outcome;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Point {
    SupervisorJournalReady,
    AuthorityCommittedBeforeGo,
}

#[derive(Clone, Debug)]
pub(super) struct OperationView {
    pub journal: PathBuf,
    pub scratch: PathBuf,
}

pub(super) struct TurnOrigin {
    run_id: String,
    turn_id: String,
    process_generation: i64,
    starting_ok: bool,
}

pub(super) struct ArtifactRef {
    generation: String,
    artifact: File,
    recipe: ProgramRecipe,
    program_path: PathBuf,
    sha256: String,
    daemon: Weak<Daemon>,
}

pub(super) fn capture_current(d: &Daemon, run: &str) -> Result<TurnOrigin> {
    capture_store(&d.store.lock().unwrap(), run, false)
}

pub(super) fn capture_result_current(d: &Daemon, run: &str) -> Result<TurnOrigin> {
    capture_store(&d.store.lock().unwrap(), run, true)
}

fn capture_store(store: &Store, run: &str, starting_ok: bool) -> Result<TurnOrigin> {
    let current = store
        .run(run)?
        .ok_or_else(|| error("mod_changed", "Artifact caller no longer exists"))?;
    let turn = store
        .turns(run)?
        .into_iter()
        .last()
        .filter(|turn| turn.status == "running" && turn.ended_ms.is_none())
        .ok_or_else(|| error("mod_changed", "Artifact caller has no current open turn"))?;
    if !matches!(current.status.as_str(), "running" | "waiting_for_user")
        && !(starting_ok && current.status == "starting") {
        return Err(error("mod_changed", "Artifact caller is not active"));
    }
    Ok(TurnOrigin {
        run_id: run.into(),
        turn_id: turn.id,
        process_generation: current.process_generation,
        starting_ok,
    })
}

fn require_origin(store: &Store, origin: &TurnOrigin) -> Result<()> {
    let current = capture_store(store, &origin.run_id, origin.starting_ok)?;
    if current.turn_id != origin.turn_id || current.process_generation != origin.process_generation
    {
        return Err(error("mod_changed", "Artifact caller turn changed"));
    }
    Ok(())
}

fn captured_version(store: &Store, origin: &TurnOrigin, binding: &str) -> Result<library::Bundle> {
    require_origin(store, origin)?;
    let saved = super::delivery::snapshot(store, &origin.turn_id)?.ok_or_else(|| {
        error(
            "unsupported_mod",
            "Artifact turn has no captured Mods authority",
        )
    })?;
    if saved["run_id"] != origin.run_id || saved["turn_id"] != origin.turn_id {
        return Err(error(
            "mod_changed",
            "Artifact capture does not match its turn",
        ));
    }
    let selected = saved["binding_snapshot"]
        .as_array()
        .and_then(|rows| {
            rows.iter()
                .find(|row| row["id"] == binding && row["enabled"] == true)
        })
        .ok_or_else(|| {
            error(
                "unsupported_mod",
                "Artifact binding was not enabled in this turn",
            )
        })?;
    let fingerprint = selected["fingerprint"]
        .as_str()
        .ok_or_else(|| error("mod_changed", "Artifact capture has no exact version"))?;
    let qualified = saved["plan"]["decisions"].as_array().is_some_and(|rows| {
        rows.iter().any(|row| {
            row["binding_id"] == binding
                && row["fingerprint"] == fingerprint
                && ((row["status"] == "selected" && row["delivery"] == "native_result_transform")
                    || row["status"] == "unsupported_program")
        })
    });
    if !qualified {
        return Err(error(
            "unsupported_mod",
            "Artifact binding was not applicable in this turn",
        ));
    }
    let captured_generation = saved["artifact_generations"][fingerprint]
        .as_str()
        .ok_or_else(|| {
            error(
                "mod_changed",
                "Artifact turn has no captured installation incarnation",
            )
        })?;
    let row: Option<(String, Option<String>)> = store.conn.query_row(
        "SELECT content,install_generation FROM mod_versions WHERE fingerprint=?1 AND mod_id=?2 AND retiring_ms IS NULL",
        params![fingerprint, selected["mod_id"].as_str().unwrap_or("")],
        |row| Ok((row.get(0)?, row.get(1)?)),
    ).optional()?;
    let (content, generation) = row.ok_or_else(|| {
        error(
            "mod_changed",
            "Confirmed artifact was removed or is retiring",
        )
    })?;
    if generation.as_deref() != Some(captured_generation) {
        return Err(error(
            "mod_changed",
            "Artifact installation incarnation changed after turn capture",
        ));
    }
    let bundle: library::Bundle = serde_json::from_str(&content)?;
    bundle.verify_private()?;
    let program = library::result_program(&bundle)
        .ok_or_else(|| error("unsupported_mod", "Captured version has no program"))?;
    if !matches!(program.recipe, ProgramRecipe::StdinFilterV1 | ProgramRecipe::RtkCargoTestV1 | ProgramRecipe::Step { .. })
        || !matches!(
            program.permission_profile,
            PermissionProfile::IsolatedStdinV1
        )
        || !program.dependencies.is_empty()
    {
        return Err(error(
            "unsupported_mod",
            "Artifact recipe or dependencies are unsupported",
        ));
    }
    Ok(bundle)
}

fn open_installed(bundle: &library::Bundle) -> Result<File> {
    let program = &library::result_program(bundle).ok_or_else(|| error("unsupported_mod", "Captured version has no program"))?;
    let root = crate::paths::mods_dir()
        .join("versions")
        .join(&bundle.manifest.id)
        .join(&bundle.fingerprint);
    let mut directory = library::private_directory(&root, false)?;
    let mut parts = program.artifact.split('/').peekable();
    while let Some(part) = parts.next() {
        if parts.peek().is_some() {
            directory =
                library::child_directory(&directory, std::ffi::OsStr::new(part), false, true)?;
            continue;
        }
        let name = std::ffi::CString::new(part)?;
        let fd = unsafe {
            libc::openat(
                directory.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDONLY | libc::O_CLOEXEC | libc::O_NOFOLLOW | libc::O_NONBLOCK,
            )
        };
        if fd < 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        let mut artifact = unsafe { File::from_raw_fd(fd) };
        let stat = artifact.metadata()?;
        if !stat.is_file()
            || stat.uid() != unsafe { libc::geteuid() }
            || stat.mode() & 0o777 != 0o500
            || stat.nlink() != 1
            || stat.len() > library::artifact_limit(&bundle.manifest, &bundle.source) as u64
        {
            return Err(error(
                "mod_changed",
                "Installed artifact descriptor is unsafe",
            ));
        }
        let mut bytes = Vec::new();
        artifact
            .by_ref()
            .take((library::artifact_limit(&bundle.manifest, &bundle.source) + 1) as u64)
            .read_to_end(&mut bytes)?;
        if bytes.is_empty()
            || bytes.len() != stat.len() as usize
            || format!("{:x}", Sha256::digest(&bytes)) != program.sha256
        {
            return Err(error(
                "mod_changed",
                "Installed artifact no longer matches its confirmed pin",
            ));
        }
        artifact.seek(SeekFrom::Start(0))?;
        return Ok(artifact);
    }
    Err(error("mod_changed", "Installed artifact path is missing"))
}

pub(super) fn acquire(d: &Arc<Daemon>, origin: &TurnOrigin, binding: &str) -> Result<ArtifactRef> {
    let _files = library::FILE_OPERATIONS.lock().unwrap();
    let store = d.store.lock().unwrap();
    let tx = store.conn.unchecked_transaction()?;
    let bundle = captured_version(&store, origin, binding)?;
    let live: i64 = tx.query_row(
        "SELECT COUNT(*) FROM mod_artifact_references WHERE state!='released'",
        [],
        |row| row.get(0),
    )?;
    if live >= 4 {
        return Err(error(
            "unsupported_mod",
            "Artifact operations are busy; finish or reconcile existing work",
        ));
    }
    let artifact = open_installed(&bundle)?;
    let program = &library::result_program(&bundle).ok_or_else(|| error("unsupported_mod", "Captured version has no program"))?;
    let program_path = crate::paths::mods_dir()
        .join("versions")
        .join(&bundle.manifest.id)
        .join(&bundle.fingerprint)
        .join(&program.artifact);
    let generation = uuid::Uuid::new_v4().simple().to_string();
    let creator = serde_json::json!({"pid":std::process::id()}).to_string();
    tx.execute("INSERT INTO mod_artifact_references(generation,run_id,turn_id,process_generation,binding_id,fingerprint,creator,state,created_ms) VALUES(?1,?2,?3,?4,?5,?6,?7,'acquired',?8)",
        params![generation,origin.run_id,origin.turn_id,origin.process_generation,binding,bundle.fingerprint,creator,now()])?;
    tx.commit()?;
    Ok(ArtifactRef {
        generation,
        artifact,
        recipe: program.recipe.clone(),
        program_path,
        sha256: program.sha256.clone(),
        daemon: Arc::downgrade(d),
    })
}

fn release_acquired(d: &Daemon, reference: &ArtifactRef) -> Result<()> {
    let _files = library::FILE_OPERATIONS.lock().unwrap();
    let store = d.store.lock().unwrap();
    store.conn.execute("UPDATE mod_artifact_references SET state='released',released_ms=?2,outcome='not_started' WHERE generation=?1 AND state='acquired'",
        params![reference.generation,now()])?;
    library::finalize_retiring(&store)
}

pub(super) fn release_unstarted(d: &Daemon, reference: ArtifactRef) -> Result<()> {
    release_acquired(d, &reference)
}

pub(super) fn run(
    d: &Arc<Daemon>,
    reference: ArtifactRef,
    input: &[u8],
    cancel: &AtomicBool,
) -> Result<Outcome> {
    run_observed(d, reference, input, cancel, &mut |_, _| {})
}

pub(super) fn recipe(reference: &ArtifactRef) -> ProgramRecipe {
    reference.recipe.clone()
}

pub(super) fn run_observed(
    d: &Arc<Daemon>,
    reference: ArtifactRef,
    input: &[u8],
    cancel: &AtomicBool,
    observer: &mut dyn FnMut(Point, &OperationView),
) -> Result<Outcome> {
    supervisor::operate(d, reference, input, cancel, observer)
}

pub(super) fn recover(d: &Daemon) -> Result<()> {
    let _files = library::FILE_OPERATIONS.lock().unwrap();
    let store = d.store.lock().unwrap();
    recover_store(&store)?;
    library::finalize_retiring(&store)
}

impl Drop for ArtifactRef {
    fn drop(&mut self) {
        if let Some(d) = self.daemon.upgrade() {
            let _ = release_acquired(&d, self);
        }
    }
}

/// Reconcile terminal supervisors first. Descriptor-only references can be
/// released only when their creating process is proven gone.
pub(crate) fn recover_store(store: &Store) -> Result<()> {
    supervisor::recover(store)?;
    let rows = {
        let mut stmt = store.conn.prepare(
            "SELECT generation,creator FROM mod_artifact_references WHERE state='acquired'",
        )?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    for (generation, creator) in rows {
        let pid = serde_json::from_str::<serde_json::Value>(&creator)
            .ok()
            .and_then(|value| value["pid"].as_u64())
            .and_then(|value| u32::try_from(value).ok());
        let Some(pid) = pid else {
            // Unknown private evidence cannot authorize deletion.
            continue;
        };
        if crate::daemon::pid_alive(pid) {
            continue;
        }
        store.conn.execute("UPDATE mod_artifact_references SET state='released',released_ms=?2,outcome='owner_gone_before_start' WHERE generation=?1 AND state='acquired'",
            params![generation,now()])?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "reference_lifetime_tests.rs"]
mod tests;
