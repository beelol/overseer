//! Skill pieces: one skill folder (`<name>/SKILL.md` and its files), exactly as Claude Code,
//! Codex and OpenCode discover a skill. A mod with three skills is three pieces; a mod with none
//! is none. Overseer delivers the pieces it serves (mods) through `skills::configure`; the tools'
//! own user and project folders are read by the tools in place and are listed here, never written.
use super::library::Bundle;
use anyhow::Result;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// One skill of a mod: its name, its files (path in the delivered folder, key in the mod,
/// executable) and a fingerprint over their exact bytes.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Piece {
    pub name: String,
    pub fingerprint: String,
    pub files: Vec<(String, String, bool)>,
}

fn fingerprint(rows: &BTreeMap<String, (String, bool)>) -> String {
    let mut hash = Sha256::new();
    for (path, (digest, exec)) in rows {
        hash.update(format!(
            "{path}\t{digest}\t{}\n",
            if *exec { "x" } else { "-" }
        ));
    }
    format!("{:x}", hash.finalize())
}

/// The mod's skills, one piece each. Files outside `skills/` (its licence and notices) travel
/// with every piece.
pub(crate) fn of_bundle(bundle: &Bundle) -> Vec<Piece> {
    let Some(skill) = super::skills::skill_files(bundle) else {
        return vec![];
    };
    let blobs = bundle.lock().map(|l| l.blobs).unwrap_or_default();
    let digest = |key: &str| match (bundle.files.get(key), blobs.get(key)) {
        (Some(text), _) => format!("{:x}", Sha256::digest(text.as_bytes())),
        (None, Some(blob)) => blob.sha256.clone(),
        _ => String::new(),
    };
    let shared: Vec<_> = skill
        .files
        .iter()
        .filter(|(dest, _, _)| !dest.starts_with("skills/"))
        .collect();
    skill
        .names
        .iter()
        .map(|name| {
            let prefix = format!("skills/{name}/");
            let files: Vec<(String, String, bool)> = skill
                .files
                .iter()
                .filter(|(dest, _, _)| dest.starts_with(&prefix))
                .chain(shared.iter().copied())
                .cloned()
                .collect();
            let rows = files
                .iter()
                .map(|(dest, key, exec)| (dest.clone(), (digest(key), *exec)))
                .collect();
            Piece {
                name: name.clone(),
                fingerprint: fingerprint(&rows),
                files,
            }
        })
        .collect()
}

/// The piece names a binding delivers: the ones its skills filter names, or all of them.
pub(crate) fn chosen(bundle: &Bundle, filter: &[String]) -> Vec<String> {
    of_bundle(bundle)
        .into_iter()
        .map(|p| p.name)
        .filter(|name| filter.is_empty() || filter.contains(name))
        .collect()
}

/// Every file the chosen pieces need, once each, in a stable order. All of a mod's pieces are
/// exactly the files it delivered before pieces existed.
pub(crate) fn files_for(bundle: &Bundle, names: &[String]) -> Vec<(String, String, bool)> {
    let Some(skill) = super::skills::skill_files(bundle) else {
        return vec![];
    };
    if skill.names.iter().all(|n| names.contains(n)) {
        return skill.files;
    }
    let mut out = BTreeMap::new();
    for piece in of_bundle(bundle)
        .into_iter()
        .filter(|p| names.contains(&p.name))
    {
        for (dest, key, exec) in piece.files {
            out.insert(dest, (key, exec));
        }
    }
    out.into_iter()
        .map(|(dest, (key, exec))| (dest, key, exec))
        .collect()
}

/// The skill folders in one of a tool's own skill folders, read only. Two folders with the same
/// SKILL.md share a fingerprint.
pub(crate) fn of_folder(root: &Path) -> Vec<Value> {
    let entries = std::fs::read_dir(root).into_iter().flatten().flatten();
    let mut rows: Vec<(String, PathBuf)> = entries
        .filter_map(|e| Some((e.file_name().to_str()?.to_string(), e.path())))
        .filter(|(name, dir)| !name.starts_with('.') && dir.join("SKILL.md").is_file())
        .collect();
    rows.sort();
    rows.into_iter()
        .map(|(name, dir)| {
            let text = std::fs::read(dir.join("SKILL.md")).ok();
            let fingerprint = text.map(|t| format!("{:x}", Sha256::digest(t)));
            json!({"name": name, "path": dir, "fingerprint": fingerprint})
        })
        .collect()
}

/// A tool's own skill folders for one account and repository, and whether each still loads when
/// that tool's built-in settings mod is off. From each tool's documented discovery paths.
pub(crate) fn tool_folders(
    harness: &str,
    account: &Path,
    home: &Path,
    repo: Option<&Path>,
) -> Vec<(PathBuf, &'static str, bool)> {
    let project = |sub: &str| repo.map(|r| (r.join(sub), "project", true));
    match harness {
        // Off is `--setting-sources project,local`: the user folder stays out, the project's loads.
        "claude" => [
            Some((account.join("skills"), "user", false)),
            project(".claude/skills"),
        ]
        .into_iter()
        .flatten()
        .collect(),
        // Off is a home with only the login: CODEX_HOME/skills stays out; ~/.agents/skills and the
        // repository's .agents/skills still load.
        "codex" | "codex-app" => [
            Some((account.join("skills"), "user", false)),
            Some((home.join(".agents/skills"), "user", true)),
            project(".agents/skills"),
        ]
        .into_iter()
        .flatten()
        .collect(),
        // OpenCode has no off switch; it also reads the Claude and agents folders.
        "opencode" | "opencode-serve" => [
            Some((account.join("skills"), "user", true)),
            Some((home.join(".claude/skills"), "user", true)),
            Some((home.join(".agents/skills"), "user", true)),
            project(".opencode/skills"),
            project(".claude/skills"),
            project(".agents/skills"),
        ]
        .into_iter()
        .flatten()
        .collect(),
        _ => vec![],
    }
}

/// `mods.skills.list`: every skill an agent on this tool and account would find, one row per
/// piece, as the binding resolver plans that agent's turn: a mod's pieces while the mod is on, the
/// owner's own skills while the tool's settings mod is on. A folder the tool still reads with its
/// settings off is a `leak`.
pub fn list(d: &crate::daemon::Daemon, p: &Value) -> Result<Value> {
    let harness =
        crate::adapters::canonical_harness(p["harness"].as_str().unwrap_or_default()).to_string();
    let repo = p["repo"]
        .as_str()
        .filter(|r| !r.is_empty())
        .map(PathBuf::from);
    let (plan, bundles, profile) = {
        let store = d.store.lock().unwrap();
        let profile = p["profile_id"]
            .as_str()
            .map(|id| store.profile(id))
            .transpose()?
            .flatten();
        let account_id = profile
            .as_ref()
            .map(|p| store.auto_account_pool_id(&p.id))
            .transpose()?
            .flatten();
        let context = super::bindings::ModContext {
            run_id: String::new(),
            role: "agent".into(),
            repo_key: String::new(),
            harness: harness.clone(),
            harness_version: None,
            account_id,
            model: None,
            native_thread_exists: false,
            local_model_selection: false,
        };
        let bundles = super::library::versions(&store)?;
        let plan =
            super::bindings::resolve(&bundles, &super::bindings::effective(&store)?, &context, 0)?;
        (plan, bundles, profile)
    };
    let mut pieces = Vec::new();
    for decision in plan
        .decisions
        .iter()
        .filter(|d| d.status == "selected" && d.delivery == "native_skills")
    {
        let Some(bundle) = bundles
            .iter()
            .find(|b| b.fingerprint == decision.fingerprint)
        else {
            continue;
        };
        for piece in of_bundle(bundle)
            .into_iter()
            .filter(|p| decision.skills.contains(&p.name))
        {
            pieces.push(json!({"name":piece.name,"fingerprint":piece.fingerprint,"served_by":"overseer","versions":versions_ok(&harness, "mod"),
                "source":{"kind":"mod","mod_id":bundle.manifest.id,"mod_name":bundle.manifest.name,"mod_fingerprint":bundle.fingerprint}}));
        }
    }
    let mut folders = Vec::new();
    if let Some(spec) = super::builtin::for_harness(&harness) {
        let settings_on = plan
            .user_settings
            .as_ref()
            .is_none_or(|u| u["enabled"] != false);
        let (account, _) = super::builtin::account_folder(spec, profile.as_ref());
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_default();
        for (root, scope, loads_when_off) in
            tool_folders(&harness, &account, &home, repo.as_deref())
        {
            // Project folders belong to the repository, not to the owner's settings.
            let listed = scope == "project" || settings_on;
            let leak = scope == "user" && !settings_on && loads_when_off;
            folders.push(json!({"path":root,"scope":scope,"listed":listed,"leak":leak}));
            if !listed && !leak {
                continue;
            }
            let source = if scope == "user" && root == account.join("skills") {
                "account"
            } else {
                scope
            };
            for row in of_folder(&root) {
                pieces.push(json!({"name":row["name"],"fingerprint":row["fingerprint"],"served_by":"tool","leak":leak,
                    "versions":!leak && versions_ok(&harness, source),
                    "source":{"kind":"folder","scope":scope,"path":row["path"],"tool":spec.label}}));
            }
        }
    }
    let note = match harness.as_str() {
        "claude" => "Versions: skills from mods and your own Claude Code skills. A project's own skill wins over a version of the same name.",
        "codex-app" => "Versions: skills from mods. Codex always reads ~/.agents/skills itself, so those skills have no versions.",
        "opencode" | "opencode-serve" => "Versions: skills from mods. OpenCode reads its own skill folders itself, so those skills have no versions.",
        "antigravity" => "Versions: skills from mods. Antigravity reads its own skill folders itself, so those skills have no versions.",
        _ => "Skill versions are not supported for this tool.",
    };
    Ok(json!({"harness":harness,"pieces":pieces,"folders":folders,"versions_note":note}))
}

/// Whether Overseer can serve versions of a skill from this source on this tool: only where it
/// serves the skill itself and the tool reports each use (`versions.rs`).
fn versions_ok(harness: &str, source: &str) -> bool {
    match (harness, source) {
        ("claude", "mod" | "account") => true,
        ("codex-app" | "opencode" | "opencode-serve" | "antigravity", "mod") => true,
        _ => false,
    }
}
