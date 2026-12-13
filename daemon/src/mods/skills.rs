//! Native on-demand delivery of reviewed immutable skill bytes. No helper is run.
use super::{
    bindings::ModContext,
    error,
    library::{self, Bundle, OwnedTree},
};
use crate::{daemon::Daemon, paths, store::Run};
use anyhow::Result;
use rusqlite::params;
use serde_json::{json, Value};
use std::sync::Arc;

// Delivery is the generic skills recipe for any installed skills bundle (MODHOOK-AC-09): the
// owner reviewed its exact files at install, and a SKILL.md that declares Claude Code hooks is
// refused there, so skills never gain execution authority.
/// The skill folders a mod hands to the harness, and every file delivered with them: a schema 1
/// `[skills]` bundle, or a schema 3 recipe's `add_skills` steps (recipes RFC, R5).
pub(crate) struct SkillFiles {
    pub names: Vec<String>,
    /// (path in the delivered plugin folder, key in the installed mod, executable)
    pub files: Vec<(String, String, bool)>,
}
pub(crate) fn skill_files(bundle: &Bundle) -> Option<SkillFiles> {
    if let Some(skills) = &bundle.manifest.skills {
        let helpers: std::collections::BTreeSet<_> = skills.entries.iter().flat_map(|e| &e.helpers).collect();
        return Some(SkillFiles {
            names: skills.entries.iter().map(|e| e.name.clone()).collect(),
            files: bundle.files.keys().filter(|k| k.starts_with("skills/") || k.as_str() == "LICENSE")
                .map(|k| (k.clone(), k.clone(), helpers.contains(k))).collect(),
        });
    }
    let lock = bundle.lock()?;
    let set = bundle.manifest.hooks.as_ref().and_then(|h| super::hooks::steps(h).ok())?;
    let steps: Vec<_> = set.get("before_launch").into_iter().flatten().filter(|s| s.action == "add_skills").collect();
    if steps.is_empty() {
        return None;
    }
    let unavailable = lock.unavailable();
    let exec = |key: &str| lock.blobs.get(key).is_some_and(|b| b.exec)
        || lock.sources.iter().any(|(n, s)| s.files.iter().any(|f| f.exec && super::hooks::source_key(Some(n), &f.path) == key));
    let keys: Vec<&String> = bundle.files.keys().chain(lock.blobs.keys()).collect();
    let mut names = std::collections::BTreeSet::new();
    let mut files = std::collections::BTreeMap::new();
    for step in steps {
        if step.source.as_ref().is_some_and(|s| unavailable.contains(s)) { continue }
        let dir = super::hooks::source_key(step.source.as_deref(), step.dir.as_deref().unwrap_or(""));
        let prefix = format!("{}/", dir.trim_end_matches('/'));
        let mut chosen = std::collections::BTreeSet::new();
        for key in &keys {
            let Some(rest) = key.strip_prefix(&prefix) else { continue };
            if let Some((name, "SKILL.md")) = rest.split_once('/') {
                if step.only.is_empty() || step.only.iter().any(|o| o == name) { chosen.insert(name.to_string()); }
            }
        }
        for key in &keys {
            let Some(rest) = key.strip_prefix(&prefix) else { continue };
            if rest.split('/').next().is_some_and(|n| chosen.contains(n)) {
                files.insert(format!("skills/{rest}"), ((*key).clone(), exec(key)));
            }
        }
        // The source's licence and notices travel with its skills.
        let source_prefix = super::hooks::source_key(step.source.as_deref(), "");
        let includes = step.source.as_ref().and_then(|s| bundle.manifest.sources.as_ref()?.get(s)).map(|s| s.include.clone()).unwrap_or_default();
        for inc in includes {
            let key = format!("{source_prefix}{inc}");
            if keys.iter().any(|k| **k == key) { files.insert(inc.clone(), (key.clone(), exec(&key))); }
        }
        names.extend(chosen);
    }
    if names.is_empty() {
        return None;
    }
    Some(SkillFiles { names: names.into_iter().collect(), files: files.into_iter().map(|(dest, (key, x))| (dest, key, x)).collect() })
}
pub(super) fn qualified(bundle: &Bundle, c: &ModContext) -> bool {
    skill_files(bundle).is_some()
        && matches!(
            c.harness.as_str(),
            "claude" | "opencode" | "opencode-serve" | "codex-app" | "antigravity"
        )
        && c.role != "child"
        // A local model on OpenCode's server gets the same served skills as the command line.
        && (!c.local_model_selection || c.harness == "opencode-serve")
}

pub(crate) fn configure(d: &Arc<Daemon>, run: &Run, turn: &str, saved: &mut Value) -> Result<()> {
    let selected: Vec<_> = saved["plan"]["decisions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|row| row["status"] == "selected" && row["delivery"] == "native_skills")
        .cloned()
        .collect();
    if selected.is_empty() {
        return Ok(());
    }
    if !matches!(
        run.harness.as_str(),
        "claude" | "opencode" | "opencode-serve" | "codex-app" | "antigravity"
    ) || saved["run_id"] != run.id
        || saved["turn_id"] != turn
    {
        return Err(error(
            "mod_changed",
            "Native skill selection no longer matches its turn",
        ));
    }
    let _files = library::FILE_OPERATIONS.lock().unwrap();
    let bundles = library::versions(&d.store.lock().unwrap())?;
    let mut plugins = Vec::new();
    let mut names = std::collections::BTreeSet::new();
    for decision in selected {
        let bundle = bundles
            .iter()
            .find(|b| {
                decision["fingerprint"] == b.fingerprint && decision["mod_id"] == b.manifest.id
            })
            .ok_or_else(|| error("mod_changed", "The captured skill bundle was removed"))?;
        bundle.verify_private()?;
        // The decision's pieces, or every piece of the mod (`pieces.rs`).
        let mut chosen: Vec<String> = serde_json::from_value(decision["skills"].clone()).unwrap_or_default();
        if chosen.is_empty() {
            chosen = super::pieces::chosen(bundle, &[]);
        }
        let files = super::pieces::files_for(bundle, &chosen);
        if files.is_empty() {
            return Err(error("unsupported_mod", "This bundle has no skills"));
        }
        let path = paths::runs_dir()
            .join(&run.id)
            .join("mods")
            .join(turn)
            .join(format!("skills-{}", uuid::Uuid::new_v4().simple()));
        let mut tree = OwnedTree::create(&path)?;
        names.extend(chosen.iter().cloned());
        let blobs = bundle.lock().map(|l| l.blobs).unwrap_or_default();
        let data = paths::data_dir();
        // agy finds a workspace root's skills in `.agents/skills`; the folder is that root.
        let under = if run.harness == "antigravity" { ".agents/" } else { "" };
        for (dest, key, exec) in &files {
            // Only skill folders and the licence: no upstream plugin, hooks or launch metadata
            // can be activated.
            let mut bytes = match (bundle.files.get(key), blobs.get(key)) {
                (Some(text), _) => text.as_bytes().to_vec(),
                (None, Some(blob)) => super::sources::read_blob(&blob.sha256)?,
                _ => return Err(error("mod_changed", "a pinned skill file is missing")),
            };
            // A skill with versions gets this turn's version, in this turn's folder (`versions.rs`).
            let skill = dest.strip_prefix("skills/").and_then(|r| r.strip_suffix("/SKILL.md")).filter(|n| !n.contains('/'));
            if let Some(name) = skill.filter(|n| super::versions::load(&data, n).is_some()) {
                let own = String::from_utf8_lossy(&bytes).to_string();
                let dir = path.join(format!("{under}skills")).join(name);
                bytes = super::versions::assign(&d.store.lock().unwrap(), &data, name, &run.id, turn, &dir, &own)?.into_bytes();
            }
            tree.write(&format!("{under}{dest}"), &bytes, if *exec { 0o500 } else { 0o600 })?;
        }
        let manifest = json!({"name":bundle.manifest.id,"version":"1.0.0","description":format!("Pinned skills of {} supplied by Overseer", bundle.manifest.name)});
        tree.write(
            ".claude-plugin/plugin.json",
            &serde_json::to_vec(&manifest)?,
            0o600,
        )?;
        tree.path_is(&path)?;
        tree.commit();
        let pieces: Vec<_> = super::pieces::of_bundle(bundle).into_iter().filter(|p| chosen.contains(&p.name))
            .map(|p| json!({"name":p.name,"fingerprint":p.fingerprint})).collect();
        plugins.push(json!({"path":path,"fingerprint":bundle.fingerprint,"name":bundle.manifest.id,"pieces":pieces}));
    }
    saved["skills_private"] = json!({"plugins":plugins,"names":names});
    saved["skills"] = json!({"transport":run.harness,"state":"prepared","catalog":"on_demand","permissions":"native_unchanged","notice":"Native skills grant no tools or permissions. Missing cross-provider or named-model delegation must be reported, never substituted. Disabling removes discovery next turn; existing conversation history is retained."});
    d.store.lock().unwrap().conn.execute(
        "UPDATE turn_mods SET content=?2 WHERE turn_id=?1",
        params![turn, saved.to_string()],
    )?;
    Ok(())
}

pub(crate) fn claude_args(saved: &Value) -> Result<Vec<String>> {
    let mut args = Vec::new();
    if let Some(rows) = saved["skills_private"]["plugins"].as_array() {
        for row in rows {
            let path = row["path"]
                .as_str()
                .ok_or_else(|| error("mod_changed", "Native skill path is missing"))?;
            let run = saved["run_id"]
                .as_str()
                .ok_or_else(|| error("mod_changed", "Native skill run is missing"))?;
            let turn = saved["turn_id"]
                .as_str()
                .ok_or_else(|| error("mod_changed", "Native skill turn is missing"))?;
            if !std::path::Path::new(path)
                .starts_with(paths::runs_dir().join(run).join("mods").join(turn))
                || !row["fingerprint"].as_str().is_some_and(|f| f.len() == 64)
            {
                return Err(error(
                    "mod_changed",
                    "Native skill path escaped its captured turn",
                ));
            }
            args.extend(["--plugin-dir".into(), path.into()]);
        }
    }
    Ok(args)
}

/// The turn's skill folders as extra workspace roots for Antigravity (same checks as Claude's).
pub(crate) fn antigravity_roots(saved: &Value) -> Result<Vec<String>> {
    Ok(claude_args(saved)?.chunks_exact(2).map(|pair| pair[1].clone()).collect())
}

/// Read the selected harness's existing native catalog before adding private roots.
/// This uses the bounded metadata reader, never a model or a helper from the Mod.
pub(crate) fn opencode_env(
    saved: &Value,
    program: &std::path::Path,
    cwd: &std::path::Path,
    env: &mut std::collections::BTreeMap<String, String>,
) -> Result<()> {
    let Some(rows) = saved["skills_private"]["plugins"].as_array() else {
        return Ok(());
    };
    if rows.is_empty() {
        return Ok(());
    }
    // Reuse the captured path/fingerprint checks used by the Claude adapter.
    let args = claude_args(saved)?;
    let roots: Vec<String> = args
        .chunks_exact(2)
        .map(|pair| {
            std::path::Path::new(&pair[1])
                .join("skills")
                .display()
                .to_string()
        })
        .collect();
    let names = saved["skills_private"]["names"]
        .as_array()
        .ok_or_else(|| error("mod_changed", "Native skill names are missing"))?;
    let bytes = crate::auto_collect::opencode_cli_output(
        program,
        env,
        cwd,
        &["debug", "skill"],
        std::time::Instant::now() + std::time::Duration::from_secs(10),
    )?;
    let catalog: Value = serde_json::from_slice(&bytes).map_err(|_| {
        error(
            "unsupported_mod",
            "OpenCode native skill metadata was not valid JSON",
        )
    })?;
    let existing = catalog.as_array().ok_or_else(|| {
        error(
            "unsupported_mod",
            "OpenCode native skill metadata was not a catalog",
        )
    })?;
    if existing
        .iter()
        .any(|row| names.iter().any(|name| row["name"] == *name))
    {
        return Err(error(
            "skill_conflict",
            "A native skill already uses one of this mod's skill names; no private skill was added",
        ));
    }
    let mut inline = env
        .get("OPENCODE_CONFIG_CONTENT")
        .map(|value| serde_json::from_str::<Value>(value))
        .transpose()?
        .unwrap_or_else(|| json!({}));
    if !inline.is_object() {
        return Err(error(
            "mod_changed",
            "OpenCode inline configuration must be an object",
        ));
    }
    if inline.get("skills").is_some_and(|value| !value.is_object()) {
        return Err(error(
            "unsupported_mod",
            "OpenCode skills configuration is not the qualified object format",
        ));
    }
    if inline.get("skills").is_none() {
        inline["skills"] = json!({});
    }
    let mut paths = match inline["skills"].get("paths") {
        None => Vec::new(),
        Some(value) => value
            .as_array()
            .filter(|rows| rows.iter().all(|row| row.is_string()))
            .cloned()
            .ok_or_else(|| error("mod_changed", "OpenCode native skill paths must be strings"))?,
    };
    paths.extend(roots.into_iter().map(Value::String));
    inline["skills"]["paths"] = json!(paths);
    env.insert("OPENCODE_CONFIG_CONTENT".into(), inline.to_string());
    Ok(())
}

/// Captured private roots for one app-server process. No config/install RPC is used.
pub(crate) fn codex_plan(saved: &Value) -> Result<Value> {
    let args = claude_args(saved)?;
    if args.is_empty() {
        return Ok(Value::Null);
    }
    let boundary = paths::runs_dir()
        .join(saved["run_id"].as_str().unwrap_or_default())
        .join("mods")
        .join(saved["turn_id"].as_str().unwrap_or_default())
        .canonicalize()?;
    let roots: Vec<_> = args
        .chunks_exact(2)
        .map(|pair| {
            let root = std::path::Path::new(&pair[1])
                .join("skills")
                .canonicalize()?;
            if !root.starts_with(&boundary) {
                return Err(error(
                    "mod_changed",
                    "Native skill root escaped its private turn",
                ));
            }
            Ok(root.display().to_string())
        })
        .collect::<Result<_>>()?;
    let names = saved["skills_private"]["names"]
        .as_array()
        .filter(|names| !names.is_empty() && names.iter().all(Value::is_string))
        .ok_or_else(|| error("mod_changed", "Captured native skill names are missing"))?;
    // Native Codex qualifies a name with its plugin: the mod's id.
    let plugins: Vec<Value> = saved["skills_private"]["plugins"].as_array().into_iter().flatten().filter_map(|p| p.get("name").cloned()).collect();
    Ok(json!({"roots":roots,"names":names,"plugins":plugins,"turn_id":saved["turn_id"]}))
}

/// Inspect both the preexisting catalog and the acknowledged process-local result.
/// A matching name alone is not proof: each selected entry must be enabled at its
/// exact captured path before any native thread or model turn is started.
pub(crate) fn check_codex_catalog(app: &Value, result: &Value, loaded: bool) -> Result<()> {
    let groups = result["data"]
        .as_array()
        .filter(|groups| groups.len() == 1)
        .ok_or_else(|| {
            error(
                "unsupported_mod",
                "Codex native skill catalog is unavailable",
            )
        })?;
    let group = &groups[0];
    let matches_workspace =
        group["cwd"]
            .as_str()
            .zip(app["cwd"].as_str())
            .is_some_and(|(actual, expected)| {
                std::fs::canonicalize(actual)
                    .ok()
                    .zip(std::fs::canonicalize(expected).ok())
                    .is_some_and(|(actual, expected)| actual == expected)
            });
    if !matches_workspace
        || group["errors"]
            .as_array()
            .is_some_and(|errors| !errors.is_empty())
    {
        return Err(error(
            "unsupported_mod",
            "Codex skill discovery did not cover the selected workspace cleanly",
        ));
    }
    let rows = group["skills"].as_array().ok_or_else(|| {
        error(
            "unsupported_mod",
            "Codex native skill entries are unavailable",
        )
    })?;
    let plan = &app["native_skills"];
    let names = plan["names"]
        .as_array()
        .ok_or_else(|| error("mod_changed", "Captured skill names are missing"))?;
    for name in names {
        let name = name.as_str()
            .ok_or_else(|| error("mod_changed", "Captured skill name is invalid"))?;
        // The reviewed staging tree carries the tstack plugin identity. Native
        // Codex qualifies its names; bare process-root catalogs are valid too.
        let plugins: Vec<String> = plan["plugins"].as_array().filter(|p| !p.is_empty()).map(|p| p.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_else(|| vec!["tstack".into()]);
        let qualified: Vec<String> = plugins.iter().map(|p| format!("{p}:{name}")).collect();
        let matches: Vec<_> = rows.iter().filter(|row| {
            row["name"].as_str().is_some_and(|actual| actual == name || qualified.iter().any(|q| q == actual))
        }).collect();
        if !loaded {
            if !matches.is_empty() {
                return Err(error("skill_conflict", "An existing native skill uses a selected skill name"));
            }
            continue;
        }
        let valid_path = matches.len() == 1
            && matches[0]["enabled"] == true
            && plan["roots"].as_array().is_some_and(|roots| {
                roots.iter().filter_map(Value::as_str).any(|root| {
                    matches[0]["path"].as_str().is_some_and(|path| {
                        std::path::Path::new(path)
                            == std::path::Path::new(root).join(name).join("SKILL.md")
                    })
                })
            });
        if !valid_path {
            return Err(error(
                "unsupported_mod",
                "Codex did not expose every selected skill at its captured private path",
            ));
        }
    }
    Ok(())
}

/// Called while the daemon owns the Store lock and current native process gate.
pub(crate) fn codex_state(
    store: &crate::store::Store,
    run_id: &str,
    app: &Value,
    state: &str,
) -> Result<Value> {
    let turn = app["native_skills"]["turn_id"]
        .as_str()
        .ok_or_else(|| error("mod_changed", "Captured native skill turn is missing"))?;
    let mut saved = super::delivery::snapshot(store, turn)?
        .ok_or_else(|| error("mod_changed", "Captured native skill snapshot is missing"))?;
    if saved["run_id"] != run_id {
        return Err(error(
            "mod_changed",
            "Native skill acknowledgment belongs to another run",
        ));
    }
    saved["skills"]["state"] = json!(state);
    store.conn.execute(
        "UPDATE turn_mods SET content=?2 WHERE turn_id=?1",
        params![turn, saved.to_string()],
    )?;
    let status = match state {
        "turn_accepted" => "transport_accepted",
        "failed" => "uncertain_after_effect",
        _ => "prepared",
    };
    super::delivery::outcome(
        store,
        turn,
        status,
        "Codex process-local skill discovery and turn acknowledgment",
    )?;
    let updated = super::delivery::snapshot(store, turn)?
        .ok_or_else(|| error("mod_changed", "Native skill snapshot disappeared"))?;
    Ok(super::delivery::public_snapshot(&updated))
}

#[cfg(test)]
mod codex_catalog_tests {
    use super::*;
    #[test]
    fn reviewed_plugin_names_keep_exact_path_enabled_and_collision_boundaries() {
        let temp=tempfile::tempdir().unwrap();let cwd=temp.path();let root=cwd.join("private-skills");
        let app=json!({"cwd":cwd,"native_skills":{"roots":[root],"names":["babysit-pr"]}});
        let entry=|name:&str|json!({"name":name,"path":root.join("babysit-pr/SKILL.md"),"enabled":true});
        let catalog=|rows:Value|json!({"data":[{"cwd":cwd,"skills":rows,"errors":[]}]});
        assert!(check_codex_catalog(&app,&catalog(json!([entry("tstack:babysit-pr")])),true).is_ok());
        assert!(check_codex_catalog(&app,&catalog(json!([entry("babysit-pr")])),true).is_ok());
        assert!(check_codex_catalog(&app,&catalog(json!([entry("tstack:babysit-pr")])),false).is_err());
        assert!(check_codex_catalog(&app,&catalog(json!([entry("other:babysit-pr")])),true).is_err());
        assert!(check_codex_catalog(&app,&catalog(json!([entry("babysit-pr"),entry("tstack:babysit-pr")])),true).is_err());
        let mut wrong=entry("tstack:babysit-pr");wrong["path"]=json!(cwd.join("foreign/SKILL.md"));
        assert!(check_codex_catalog(&app,&catalog(json!([wrong])),true).is_err());
        let mut disabled=entry("tstack:babysit-pr");disabled["enabled"]=json!(false);
        assert!(check_codex_catalog(&app,&catalog(json!([disabled])),true).is_err());
    }
}
