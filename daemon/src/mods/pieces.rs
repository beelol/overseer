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

/// Folder pieces read for a listing: at most this many files and bytes per skill.
const FOLDER_FILES: usize = 127;
const FOLDER_BYTES: u64 = 4 * 1024 * 1024;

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

/// The skill folders in one of a tool's own skill folders. Read only; a folder that is too large
/// or unreadable is listed without a fingerprint.
pub(crate) fn of_folder(root: &Path) -> Vec<Value> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return vec![];
    };
    let mut names: Vec<String> = entries
        .flatten()
        .filter(|e| e.path().join("SKILL.md").is_file())
        .filter_map(|e| e.file_name().to_str().map(str::to_string))
        .filter(|name| !name.starts_with('.'))
        .collect();
    names.sort();
    names
        .into_iter()
        .map(|name| {
            let dir = root.join(&name);
            json!({"name":name,"path":dir,"fingerprint":folder_fingerprint(&dir)})
        })
        .collect()
}

fn folder_fingerprint(dir: &Path) -> Option<String> {
    let mut rows = BTreeMap::new();
    let mut stack = vec![PathBuf::new()];
    let mut bytes = 0;
    while let Some(rel) = stack.pop() {
        for entry in std::fs::read_dir(dir.join(&rel)).ok()?.flatten() {
            let name = entry.file_name().to_str()?.to_string();
            if name.starts_with('.') {
                continue;
            }
            let rel = rel.join(&name);
            let meta = std::fs::metadata(entry.path()).ok()?;
            if meta.is_dir() {
                if rel.components().count() > 8 {
                    return None;
                }
                stack.push(rel);
            } else if meta.is_file() {
                bytes += meta.len();
                if rows.len() >= FOLDER_FILES || bytes > FOLDER_BYTES {
                    return None;
                }
                use std::os::unix::fs::PermissionsExt;
                let data = std::fs::read(entry.path()).ok()?;
                rows.insert(
                    rel.display().to_string(),
                    (
                        format!("{:x}", Sha256::digest(&data)),
                        meta.permissions().mode() & 0o111 != 0,
                    ),
                );
            }
        }
    }
    Some(fingerprint(&rows))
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

/// Whether the tool's own settings (its built-in settings mod, e.g. "Claude Code settings") are on
/// for all agents: the one setting that decides whether the owner's own skills are listed and sent.
pub(crate) fn own_settings_on(
    bindings: &[super::bindings::ModBinding],
    spec: &super::builtin::Spec,
) -> bool {
    let all = bindings
        .iter()
        .filter(|b| b.mod_id == spec.id && matches!(b.scope, super::bindings::ModScope::AllAgents));
    // No binding: the tool loads its own settings, as the plain CLI would (`bindings::user_settings`).
    all.clone().next().is_none() || all.into_iter().any(|b| b.enabled)
}

/// `mods.skills.list`: every skill an agent on this tool, account and repository would find, one
/// row per piece. A mod's pieces are listed while the mod is on; the owner's own skills while the
/// tool's settings mod is on. A folder the tool still reads with its settings off is a `leak`.
pub fn list(d: &crate::daemon::Daemon, p: &Value) -> Result<Value> {
    let harness =
        crate::adapters::canonical_harness(p["harness"].as_str().unwrap_or_default()).to_string();
    let repo = p["repo"]
        .as_str()
        .filter(|r| !r.is_empty())
        .map(PathBuf::from);
    let (bindings, versions, profile) = {
        let store = d.store.lock().unwrap();
        let profile = match p["profile_id"].as_str() {
            Some(id) => store.profile(id)?,
            None => None,
        };
        (
            super::bindings::effective(&store)?,
            super::library::versions(&store)?,
            profile,
        )
    };
    let on: Vec<_> = bindings
        .iter()
        .filter(|b| b.enabled && matches!(b.scope, super::bindings::ModScope::AllAgents))
        .collect();
    let mut pieces = Vec::new();
    for bundle in &versions {
        let Some(binding) = on
            .iter()
            .find(|b| b.mod_id == bundle.manifest.id && b.fingerprint == bundle.fingerprint)
        else {
            continue;
        };
        for piece in of_bundle(bundle).into_iter().filter(|p| {
            binding.filters.skills.is_empty() || binding.filters.skills.contains(&p.name)
        }) {
            pieces.push(json!({"name":piece.name,"fingerprint":piece.fingerprint,"served_by":"overseer","versions":versions_ok(&harness, "mod"),
                "source":{"kind":"mod","mod_id":bundle.manifest.id,"mod_name":bundle.manifest.name,"mod_fingerprint":bundle.fingerprint}}));
        }
    }
    let mut folders = Vec::new();
    if let Some(spec) = super::builtin::for_harness(&harness) {
        let settings_on = own_settings_on(&bindings, spec);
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
            for row in of_folder(&root) {
                let versions = if leak {
                    false
                } else {
                    versions_ok(
                        &harness,
                        if scope == "user" && root == account.join("skills") {
                            "account"
                        } else {
                            scope
                        },
                    )
                };
                pieces.push(json!({"name":row["name"],"fingerprint":row["fingerprint"],"served_by":"tool","leak":leak,"versions":versions,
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
        ("codex-app" | "opencode", "mod") => true,
        _ => false,
    }
}
