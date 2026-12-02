//! Built-in mods for your own harness settings (mods RFC).
//!
//! Each built-in points at the harness's existing user configuration: the harness reads it in
//! place, as the plain CLI would. Overseer never copies, reads into a mod, or writes those files.
//! On or off is a binding like any other mod's, at any scope; off maps to the harness's own
//! launch switch where one exists, and is shown as not applied where none does.
use super::{
    bindings::{ModBinding, ModFilters, ModScope},
    library::Bundle,
    manifest::Manifest,
};
use crate::store::{Profile, Store};
use anyhow::Result;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

pub struct Spec {
    pub id: &'static str,
    pub name: &'static str,
    /// The harness family the mod belongs to (a profile's harness).
    pub family: &'static str,
    pub label: &'static str,
    /// Run harnesses (transports) whose agents read these files.
    pub harnesses: &'static [&'static str],
    pub summary: &'static str,
    /// Why the mod is not used on another harness's agent.
    pub other_harness: &'static str,
    /// Files and folders the harness reads, relative to the account folder.
    pub files: &'static [&'static str],
}

pub const SPECS: &[Spec] = &[
    Spec {
        id: "claude-settings",
        name: "Claude Code settings",
        family: "claude",
        label: "Claude Code",
        harnesses: &["claude"],
        summary: "Claude Code's own CLAUDE.md, settings (hooks, enabled plugins), skills, agents, output styles and MCP servers, read in place.",
        other_harness: "This built-in mod is for Claude Code agents",
        files: &["CLAUDE.md", "settings.json", "skills/", "agents/", "output-styles/", ".claude.json"],
    },
    Spec {
        id: "codex-settings",
        name: "Codex settings",
        family: "codex",
        label: "Codex",
        harnesses: &["codex-app"],
        summary: "Codex's own AGENTS.md (or AGENTS.override.md), config.toml (MCP, hooks, plugins, developer instructions) and ~/.agents/skills, read in place.",
        other_harness: "This built-in mod is for Codex agents",
        files: &["AGENTS.md", "AGENTS.override.md", "config.toml", "~/.agents/skills/"],
    },
    Spec {
        id: "opencode-settings",
        name: "OpenCode settings",
        family: "opencode",
        label: "OpenCode",
        harnesses: &["opencode", "opencode-serve"],
        summary: "OpenCode's own opencode.json, AGENTS.md, agents, commands, plugins and skills, read in place.",
        other_harness: "This built-in mod is for OpenCode agents",
        files: &["opencode.json", "AGENTS.md", "agents/", "commands/", "plugins/", "skills/"],
    },
];

/// How "off" reaches one run harness: the exact launch switch, or why it cannot.
pub enum Off {
    /// Claude Code: `--setting-sources project,local` (user sources excluded).
    ClaudeProjectLocal,
    /// Codex app server: a Codex home holding only the account's login and sessions
    /// (`codex_host::settings_off_home`); the app server has no switch that skips the user layer.
    CodexSettingsHome,
    NotApplied(&'static str),
}
pub const CLAUDE_OFF: &str = "claude_setting_sources_project_local";
pub const CODEX_OFF: &str = "codex_app_server_settings_off_home";

pub fn off_route(harness: &str) -> Off {
    match harness {
        "claude" => Off::ClaudeProjectLocal,
        "codex" | "codex-app" => Off::CodexSettingsHome,
        _ => Off::NotApplied("Not applied on OpenCode: it has no switch that skips OpenCode's global configuration without changing HOME, so OpenCode's own settings still load"),
    }
}

pub fn spec(id: &str) -> Option<&'static Spec> {
    SPECS.iter().find(|spec| spec.id == id)
}
pub fn for_harness(harness: &str) -> Option<&'static Spec> {
    let harness = crate::adapters::canonical_harness(harness);
    SPECS.iter().find(|spec| spec.harnesses.contains(&harness))
}
fn fingerprint(spec: &Spec) -> String {
    format!(
        "{:x}",
        Sha256::digest(format!("overseer-builtin:{}:1", spec.id).as_bytes())
    )
}

/// Built-in versions. They are never stored, installed or removed; resolution uses them beside
/// the library's installed versions.
pub fn bundles() -> Vec<Bundle> {
    SPECS
        .iter()
        .map(|spec| Bundle {
            manifest: Manifest {
                schema_version: 1,
                id: spec.id.into(),
                name: spec.name.into(),
                version: "1".into(),
                summary: spec.summary.into(),
                source: format!("builtin:{}", spec.id),
                homepage: None,
                rules: None,
                style: None,
                tools: None,
                hooks: None,
                context: None,
                program: None,
                programs: None,
                limits: None,
                harness_options: None,
                skills: None,
                defaults: None,
                permissions: None,
                sources: None,
                build: None,
            },
            fingerprint: fingerprint(spec),
            source: format!("builtin:{}", spec.id),
            installed_ms: 0,
            files: BTreeMap::new(),
            artifact: None,
            pin: None,
        })
        .collect()
}

/// The exact built-in version this bundle is, when it is one (id, source and fingerprint).
pub fn of(bundle: &Bundle) -> Option<&'static Spec> {
    spec(&bundle.manifest.id).filter(|spec| {
        bundle.source == format!("builtin:{}", spec.id) && bundle.fingerprint == fingerprint(spec)
    })
}
pub fn is_builtin_id(id: &str) -> bool {
    spec(id).is_some()
}

pub fn default_id(spec: &Spec, scope: &ModScope) -> String {
    let at = match scope {
        ModScope::Overseer => "overseer",
        _ => "all-agents",
    };
    format!("builtin-{}-{at}", spec.id)
}
/// Default bindings: on for all agents, off for Overseer's own session.
pub fn defaults() -> Vec<ModBinding> {
    SPECS
        .iter()
        .flat_map(|spec| {
            [(ModScope::AllAgents, true), (ModScope::Overseer, false)].map(|(scope, enabled)| {
                ModBinding {
                    id: default_id(spec, &scope),
                    mod_id: spec.id.into(),
                    version: "1".into(),
                    fingerprint: fingerprint(spec),
                    scope,
                    enabled,
                    required: false,
                    locked: false,
                    filters: ModFilters::default(),
                    changed_ms: 0,
                    actor: "default".into(),
                }
            })
        })
        .collect()
}
/// Flagship bundled mods (Overtune): on for all agents by default, switchable like any binding.
/// Test daemons start without them (`OVERSEER_TEST_FLAGSHIP_DEFAULTS=off`) so existing fixtures
/// keep their exact prompts; the Overtune tests turn them back on.
pub fn flagship_defaults() -> Vec<ModBinding> {
    flagship_defaults_with(&[])
}
/// The flagship defaults, following the newest installed version of each flagship mod (an update
/// the owner accepted is never replaced by an older catalog pin); the catalog's pin when none is.
pub fn flagship_defaults_with(installed: &[Bundle]) -> Vec<ModBinding> {
    if !super::library::flagship_active() {
        return Vec::new();
    }
    super::library::flagship()
        .into_iter()
        .filter_map(|entry| {
            // The newest installed version's manifest, else the pinned one when it was read.
            let newest = installed.iter().filter(|v| v.manifest.id == entry.id).max_by_key(|v| v.installed_ms);
            let manifest = newest.map(|v| v.manifest.clone()).or_else(|| entry.cached_manifest())?;
            let fingerprint = newest.map(|v| v.fingerprint.clone()).unwrap_or(entry.fingerprint.clone());
            Some((manifest, fingerprint))
        })
        .flat_map(|(manifest, fingerprint)| {
            let version = manifest.version.clone();
            let applies = manifest.defaults.as_ref().map(|d| d.applies.clone()).filter(|a| !a.is_empty())
                .unwrap_or_else(|| vec!["agents".into()]);
            applies.into_iter().filter_map(move |place| {
                let (suffix, scope) = match place.as_str() {
                    "agents" => ("all-agents", ModScope::AllAgents),
                    "overseer" => ("overseer", ModScope::Overseer),
                    "watchers" => ("watchers", ModScope::Watchers),
                    _ => return None,
                };
                Some(ModBinding {
                    id: format!("flagship-{}-{}", manifest.id, suffix),
                    mod_id: manifest.id.clone(),
                    version: version.clone(),
                    fingerprint: fingerprint.clone(),
                    scope,
                    enabled: true,
                    required: false,
                    locked: false,
                    filters: ModFilters::default(),
                    changed_ms: 0,
                    actor: "default".into(),
                })
            })
        })
        .collect()
}
pub fn default_binding(id: &str) -> Option<ModBinding> {
    defaults().into_iter().chain(flagship_defaults()).find(|binding| binding.id == id)
}
/// Stored bindings plus every default a stored row (the owner's change) has not replaced.
pub fn effective(stored: Vec<ModBinding>, installed: &[Bundle]) -> Vec<ModBinding> {
    let mut stored = stored;
    for default in defaults().into_iter().chain(flagship_defaults_with(installed)) {
        if !stored.iter().any(|binding| binding.id == default.id) {
            stored.push(default);
        }
    }
    stored.sort_by(|a, b| a.id.cmp(&b.id));
    stored
}

fn home() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/var/empty"))
}
/// The folder this account's harness reads its user settings from, by the same rules the launch
/// uses (`Daemon::profile_env`), without creating or reading anything.
pub fn account_folder(spec: &Spec, profile: Option<&Profile>) -> (PathBuf, &'static str) {
    account_folder_for(spec.family, profile)
}

/// `account_folder` by harness family (claude, codex or opencode): also where the harness keeps
/// the account's sessions (G5).
pub fn account_folder_for(family: &str, profile: Option<&Profile>) -> (PathBuf, &'static str) {
    let managed = profile
        .filter(|p| !p.is_system)
        .and_then(|p| p.home.as_deref())
        .map(Path::new);
    let system = |key: &str, default: &str| {
        crate::paths::system_home_override()
            .map(|sys| PathBuf::from(sys).join(default))
            .or_else(|| crate::adapters::chosen_login_dir(key).map(PathBuf::from))
            .unwrap_or_else(|| home().join(default))
    };
    match (family, managed) {
        ("claude", Some(home)) => (home.join("claude"), "overseer"),
        ("codex", Some(home)) => (home.join("codex"), "overseer"),
        ("opencode", Some(home)) => (home.join("config").join("opencode"), "overseer"),
        ("claude", None) => (system("CLAUDE_CONFIG_DIR", ".claude"), "desktop"),
        ("codex", None) => (system("CODEX_HOME", ".codex"), "desktop"),
        _ => (
            crate::paths::system_opencode_env().get("XDG_CONFIG_HOME").map(PathBuf::from)
                .or_else(|| std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from))
                .unwrap_or_else(|| home().join(".config"))
                .join("opencode"),
            "desktop",
        ),
    }
}
fn paths(spec: &Spec, folder: &Path, kind: &str) -> Vec<Value> {
    spec.files
        .iter()
        .map(|file| {
            let path = if let Some(rest) = file.strip_prefix("~/") {
                home().join(rest)
            } else if *file == ".claude.json"
                && kind == "desktop"
                && crate::paths::system_home_override().is_none()
                && crate::adapters::chosen_login_dir("CLAUDE_CONFIG_DIR").is_none()
            {
                // Claude keeps MCP servers in ~/.claude.json unless CLAUDE_CONFIG_DIR is set.
                home().join(".claude.json")
            } else {
                folder.join(file.trim_end_matches('/'))
            };
            // Paths only: the daemon never reads, lists or stats your files for the card.
            json!({"name":file,"path":path,"folder":file.ends_with('/')})
        })
        .collect()
}
fn folder_row(spec: &Spec, profile: Option<&Profile>) -> Value {
    let (folder, kind) = account_folder(spec, profile);
    json!({"profile_id":profile.map(|p| p.id.clone()),"profile_name":profile.map(|p| p.name.clone()),
        "kind":kind,"folder":folder,"paths":paths(spec, &folder, kind),
        "note":if kind == "overseer" { "This account's own folder, which Overseer signed in" } else { "The desktop's own folder, read in place" }})
}

/// What the Mods list shows for each built-in: its version, which folders each account reads,
/// the exact paths, and how "off" reaches each of its transports.
pub fn describe(store: &Store) -> Result<Vec<Value>> {
    let profiles = store.profiles()?;
    Ok(bundles()
        .iter()
        .map(|bundle| {
            let spec = of(bundle).expect("built-in bundles are their own specs");
            let mut folders: Vec<Value> = profiles
                .iter()
                .filter(|p| p.harness == spec.family || (spec.family == "codex" && p.harness == "codex-app"))
                .map(|p| folder_row(spec, Some(p)))
                .collect();
            if folders.is_empty() {
                folders.push(folder_row(spec, None));
            }
            let off: Vec<Value> = spec
                .harnesses
                .iter()
                .map(|harness| match off_route(harness) {
                    Off::ClaudeProjectLocal => json!({"harness":harness,"applied":true,"launch":"--setting-sources project,local","note":"Off loads project and local settings only"}),
                    Off::CodexSettingsHome => json!({"harness":harness,"applied":true,"launch":"CODEX_HOME with login and sessions only","note":"Off runs Codex on a home holding only your login and sessions, so its config.toml, AGENTS.md, skills folder and plugins stay out. ~/.agents/skills still loads: Codex reads it from your home folder"}),
                    Off::NotApplied(reason) => json!({"harness":harness,"applied":false,"launch":null,"note":reason}),
                })
                .collect();
            let mut public = bundle.public();
            public["builtin"] = json!({"harness":spec.family,"label":spec.label,"harnesses":spec.harnesses,
                "folders":folders,"off":off,"writes":"never","copies":"never",
                "defaults":{"all_agents":true,"overseer":false}});
            public
        })
        .collect())
}

/// The account folder the run's harness reads, for the Applied view.
pub fn run_folder(store: &Store, harness: &str, profile_id: Option<&str>) -> Result<Option<Value>> {
    let Some(spec) = for_harness(harness) else {
        return Ok(None);
    };
    let profile = profile_id
        .map(|id| store.profile(id))
        .transpose()?
        .flatten();
    Ok(Some(folder_row(spec, profile.as_ref())))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mods::bindings::{resolve, ModContext};

    fn ctx(harness: &str, role: &str) -> ModContext {
        ModContext {
            run_id: "run-a".into(),
            role: role.into(),
            repo_key: "/repo/.git".into(),
            harness: harness.into(),
            harness_version: None,
            account_id: None,
            model: None,
            native_thread_exists: false,
            local_model_selection: false,
        }
    }
    fn plan(bindings: &[ModBinding], c: &ModContext) -> serde_json::Value {
        serde_json::to_value(resolve(&bundles(), bindings, c, 1).unwrap()).unwrap()
    }
    fn set(id: &str, enabled: bool) -> ModBinding {
        let mut binding = default_binding(id).unwrap();
        binding.enabled = enabled;
        binding.actor = "owner".into();
        binding
    }
    fn agent_off(spec: &str) -> ModBinding {
        let mut binding = default_binding(&format!("builtin-{spec}-all-agents")).unwrap();
        binding.id = format!("mb-{spec}-agent");
        binding.scope = ModScope::Agent {
            run_id: "run-a".into(),
        };
        binding.enabled = false;
        binding
    }

    #[test]
    fn defaults_are_on_for_all_agents_and_off_for_overseers_session() {
        let defaults = defaults();
        assert_eq!(defaults.len(), 6);
        for spec in SPECS {
            let rows: Vec<_> = defaults.iter().filter(|b| b.mod_id == spec.id).collect();
            assert!(
                rows.iter()
                    .any(|b| b.scope == ModScope::AllAgents && b.enabled),
                "{}",
                spec.id
            );
            assert!(
                rows.iter()
                    .any(|b| b.scope == ModScope::Overseer && !b.enabled),
                "{}",
                spec.id
            );
        }
        let all = effective(vec![], &[]);
        for (harness, route) in [("claude", Some(CLAUDE_OFF)), ("codex", Some(CODEX_OFF))] {
            let agent = plan(&all, &ctx(harness, "agent"));
            assert_eq!(
                agent["user_settings"]["enabled"], true,
                "{harness}: {agent}"
            );
            assert_eq!(agent["user_settings"]["off_route"], json!(null));
            let overseer = plan(&all, &ctx(harness, "overseer"));
            assert_eq!(
                overseer["user_settings"]["enabled"], false,
                "{harness}: {overseer}"
            );
            assert_eq!(overseer["user_settings"]["off_route"], json!(route));
            assert_eq!(overseer["user_settings"]["applied"], true);
        }
        // Built-ins add no text, versions or fingerprints: a turn with nothing else stays "none".
        let agent = plan(&all, &ctx("claude", "agent"));
        assert_eq!(agent["versions"], json!([]));
        assert_eq!(agent["rules_text"], "");
        // A watcher has no default binding and loads your settings as the plain CLI would.
        let watcher = plan(&all, &ctx("claude", "watcher"));
        assert_eq!(watcher["user_settings"]["enabled"], true);
        assert_eq!(watcher["user_settings"]["binding_id"], json!(null));
        // The generic harness has no settings of its own.
        assert!(plan(&all, &ctx("generic", "agent"))
            .get("user_settings")
            .is_none());
    }

    #[test]
    fn agent_scope_off_beats_all_agents_on_and_the_reverse() {
        let all = effective(vec![agent_off("claude-settings")], &[]);
        let off = plan(&all, &ctx("claude", "agent"));
        assert_eq!(off["user_settings"]["enabled"], false, "{off}");
        assert_eq!(
            off["user_settings"]["binding_id"],
            "mb-claude-settings-agent"
        );
        let decision = off["decisions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|d| d["binding_id"] == "builtin-claude-settings-all-agents")
            .unwrap();
        assert_eq!(decision["status"], "overridden");
        // Another agent keeps the everywhere default.
        let mut other = ctx("claude", "agent");
        other.run_id = "run-b".into();
        assert_eq!(plan(&all, &other)["user_settings"]["enabled"], true);
        // Everywhere off, one repository on: that repository's agents load your settings.
        let mut repo = default_binding("builtin-codex-settings-all-agents").unwrap();
        repo.id = "mb-codex-repo".into();
        repo.scope = ModScope::Repository {
            repo_key: "/repo/.git".into(),
        };
        let all = effective(vec![set("builtin-codex-settings-all-agents", false), repo], &[]);
        assert_eq!(
            plan(&all, &ctx("codex", "agent"))["user_settings"]["enabled"],
            true
        );
        let mut elsewhere = ctx("codex", "agent");
        elsewhere.repo_key = "/other/.git".into();
        assert_eq!(
            plan(&all, &elsewhere)["user_settings"]["off_route"],
            CODEX_OFF
        );
        // The owner can turn Overseer's session on too.
        let all = effective(vec![set("builtin-claude-settings-overseer", true)], &[]);
        assert_eq!(
            plan(&all, &ctx("claude", "overseer"))["user_settings"]["enabled"],
            true
        );
    }

    #[test]
    fn each_harness_shows_only_its_own_built_in_and_marks_unapplied_off() {
        let all = effective(vec![
            set("builtin-codex-settings-all-agents", false),
            set("builtin-opencode-settings-all-agents", false),
        ], &[]);
        let claude = plan(&all, &ctx("claude", "agent"));
        for d in claude["decisions"].as_array().unwrap() {
            if d["mod_id"] != "claude-settings" && d["status"] != "not_in_scope" {
                assert_eq!(d["status"], "not_for_harness", "{d}");
            }
        }
        // Codex applies off through its settings-off home.
        let codex = plan(&all, &ctx("codex-app", "agent"));
        assert_eq!(codex["user_settings"]["enabled"], false);
        assert_eq!(codex["user_settings"]["applied"], true);
        assert_eq!(codex["user_settings"]["off_route"], CODEX_OFF);
        for harness in ["opencode", "opencode-serve"] {
            let p = plan(&all, &ctx(harness, "agent"));
            assert_eq!(p["user_settings"]["enabled"], false, "{harness}");
            assert_eq!(
                p["user_settings"]["applied"], false,
                "{harness}: must be marked, never dropped"
            );
            assert_eq!(p["user_settings"]["off_route"], json!(null));
            assert!(
                p["user_settings"]["reason"]
                    .as_str()
                    .unwrap()
                    .starts_with("Not applied on"),
                "{harness}"
            );
            let own = p["decisions"]
                .as_array()
                .unwrap()
                .iter()
                .find(|d| d["binding_id"] == p["user_settings"]["binding_id"])
                .unwrap();
            assert_eq!(own["delivery"], "unsupported");
        }
    }

    #[test]
    fn built_in_bundles_are_recognised_only_by_their_exact_identity() {
        for bundle in bundles() {
            assert!(of(&bundle).is_some());
            let mut imposter = bundle.clone();
            imposter.source = "/tmp/folder".into();
            assert!(of(&imposter).is_none());
            let mut imposter = bundle.clone();
            imposter.fingerprint = "0".repeat(64);
            assert!(of(&imposter).is_none());
        }
    }

    fn tree(root: &Path) -> Vec<(String, Vec<u8>, std::time::SystemTime)> {
        let mut out = Vec::new();
        let mut stack = vec![root.to_path_buf()];
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).unwrap() {
                let entry = entry.unwrap();
                let path = entry.path();
                let meta = std::fs::symlink_metadata(&path).unwrap();
                if meta.is_dir() {
                    stack.push(path.clone());
                }
                let bytes = if meta.is_file() {
                    std::fs::read(&path).unwrap()
                } else {
                    vec![]
                };
                out.push((
                    path.strip_prefix(root).unwrap().display().to_string(),
                    bytes,
                    meta.modified().unwrap(),
                ));
            }
        }
        out.sort_by(|a, b| a.0.cmp(&b.0));
        out
    }

    /// The card names each account's folder and the exact paths, and neither describing the
    /// built-ins nor launching any harness on or off writes under the account folders.
    #[test]
    fn listing_and_launching_write_nothing_under_your_folders() {
        use crate::adapters::{launch, LaunchReq};
        use crate::mods::delivery::TurnMods;
        let root = tempfile::tempdir().unwrap();
        let accounts = root.path().join("accounts");
        for (dir, file) in [
            ("claude", "CLAUDE.md"),
            ("claude", "settings.json"),
            ("codex", "AGENTS.md"),
            ("codex", "config.toml"),
            ("config/opencode", "opencode.json"),
        ] {
            std::fs::create_dir_all(accounts.join(dir)).unwrap();
            std::fs::write(accounts.join(dir).join(file), format!("owner {file}\n")).unwrap();
        }
        let before = tree(&accounts);
        let store = Store::open(&root.path().join("state.sqlite")).unwrap();
        for harness in ["claude", "codex", "opencode"] {
            store.conn.execute("INSERT INTO profiles(id,name,harness,home,is_system,created_ms) VALUES(?1,?1,?2,?3,0,1)",
                rusqlite::params![format!("p-{harness}"), harness, accounts.display().to_string()]).unwrap();
        }
        let described = describe(&store).unwrap();
        let claude = described
            .iter()
            .find(|row| row["id"] == "claude-settings")
            .unwrap();
        let folder = claude["builtin"]["folders"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["profile_id"] == "p-claude")
            .unwrap();
        assert_eq!(folder["kind"], "overseer");
        assert_eq!(
            folder["folder"],
            accounts.join("claude").display().to_string()
        );
        assert!(folder["paths"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["path"] == accounts.join("claude/CLAUDE.md").display().to_string()));
        let opencode = described
            .iter()
            .find(|row| row["id"] == "opencode-settings")
            .unwrap();
        assert!(opencode["builtin"]["folders"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["folder"] == accounts.join("config/opencode").display().to_string()));
        assert_eq!(opencode["builtin"]["off"][0]["applied"], false);
        let env = BTreeMap::from([
            (
                "CLAUDE_CONFIG_DIR".to_string(),
                accounts.join("claude").display().to_string(),
            ),
            (
                "CODEX_HOME".to_string(),
                accounts.join("codex").display().to_string(),
            ),
        ]);
        for harness in ["claude", "codex-app", "opencode"] {
            for enabled in [true, false] {
                let all = effective(vec![set(
                    &format!("builtin-{}-all-agents", for_harness(harness).unwrap().id),
                    enabled,
                )], &[]);
                let mut saved = json!({"text":"","digest":format!("{:x}", Sha256::digest(b""))});
                saved["plan"] = plan(&all, &ctx(harness, "agent"));
                let mods = TurnMods { saved };
                launch(
                    harness,
                    &LaunchReq {
                        cwd: root.path(),
                        prompt: "work",
                        mods: Some(&mods),
                        // OpenCode with no model would first read its configuration's default
                        // model by running OpenCode (main #766); a local one keeps this to files.
                        model: (harness == "opencode").then_some("ollama/fixture-local"),
                        effort: None,
                        sandbox: Some("workspace-write"),
                        profile_env: env.clone(),
                        resume_session: None, resume_at: None, fork_session: false,
                        program_override: Some("/bin/true"),
                        args_override: None,
                        extra_args: &[],
                        permission_mode: None,
                        images: &[],
                        swarm_worker: false,
                        swarm_tools: None,
                        system_preface: None,
                    },
                )
                .unwrap();
            }
        }
        assert_eq!(
            tree(&accounts),
            before,
            "nothing under the account folders may change"
        );
    }
}
