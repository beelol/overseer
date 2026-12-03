use super::error;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::path::{Component, Path};

pub const MANIFEST_LIMIT: usize = 64 * 1024;
pub const TEXT_LIMIT: usize = 32 * 1024;
pub const BUNDLE_LIMIT: usize = 1024 * 1024;
pub const FILE_LIMIT: usize = 128;
// Binary budgets are separate from the unchanged 1-MiB text budget.
pub const ARTIFACT_LIMIT: usize = 4 * 1024 * 1024;
pub const ARTIFACT_BUNDLE_LIMIT: usize = ARTIFACT_LIMIT;
/// All of a turn's Mods text together, for a harness that takes it ahead of each message.
pub const DELIVERY_LIMIT: usize = 32 * 1024;
/// The same, for a harness with its own instructions channel. One launch argument carries it on
/// Claude Code, so it stays well under macOS's 1-MiB argument limit.
pub const NATIVE_DELIVERY_LIMIT: usize = 128 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProgramRecipe {
    StdinFilterV1,
    RtkCargoTestV1,
    /// A schema 3 recipe's `tool_result` step with `output = "result"` (recipes RFC, R6): its own
    /// arguments, the tool's raw output on stdin or the JSON record, and the one tool and command
    /// pattern it applies to. Never written in a manifest's `[program]`.
    Step { args: Vec<String>, raw: bool, tool: String, command: Option<String>, #[serde(default)] env: Vec<(String, String)> },
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionProfile {
    IsolatedStdinV1,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ContextRecipe {
    TrailCodeV1,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SnapshotPermissionProfile {
    IsolatedWorkspaceSnapshotV1,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ArtifactPin {
    pub artifact: String,
    pub sha256: String,
    pub source: String,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Program {
    pub artifact: String,
    pub sha256: String,
    pub source: String,
    pub recipe: ProgramRecipe,
    pub permission_profile: PermissionProfile,
    pub dependencies: Vec<ArtifactPin>,
}
impl Program {
    pub fn pins(&self) -> impl Iterator<Item = (&str, &str)> {
        std::iter::once((self.artifact.as_str(), self.sha256.as_str())).chain(
            self.dependencies
                .iter()
                .map(|p| (p.artifact.as_str(), p.sha256.as_str())),
        )
    }
    fn validate(&self) -> Result<()> {
        // Fixed recipes are standalone binaries. Importing a dependency
        // is not enough to qualify its loader/runtime permissions.
        if matches!(self.recipe, ProgramRecipe::Step { .. }) {
            return Err(error("unsupported_mod", "program recipes are stdin_filter_v1 or rtk_cargo_test_v1; a recipe's own program is a tool_result step"));
        }
        if !self.dependencies.is_empty() {
            return Err(error("unsupported_mod", "program recipes require an explicit empty dependency list; dependency loading is unsupported"));
        }
        fn pin(path: &str, digest: &str, source: &str) -> Result<()> {
            relative(path)?;
            if path.len() > 512
                || path.chars().any(char::is_control)
                || digest.len() != 64
                || !digest
                    .bytes()
                    .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
                || source.trim().is_empty()
                || source.len() > 512
                || source.chars().any(char::is_control)
            {
                return Err(error(
                    "invalid_mod",
                    "program artifacts require bounded paths, exact SHA-256 and a pinned source",
                ));
            }
            Ok(())
        }
        pin(&self.artifact, &self.sha256, &self.source)?;
        for p in &self.dependencies {
            pin(&p.artifact, &p.sha256, &p.source)?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ContextProvider {
    pub artifact: String,
    pub sha256: String,
    pub source: String,
    pub package_json: String,
    pub package_json_sha256: String,
    pub package_lock: String,
    pub package_lock_sha256: String,
    pub recipe: ContextRecipe,
    pub permission_profile: SnapshotPermissionProfile,
}

fn exact_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

impl ContextProvider {
    pub fn pins(&self) -> impl Iterator<Item = (&str, &str)> {
        [
            (self.artifact.as_str(), self.sha256.as_str()),
            (self.package_json.as_str(), self.package_json_sha256.as_str()),
            (self.package_lock.as_str(), self.package_lock_sha256.as_str()),
        ]
        .into_iter()
    }

    fn validate(&self) -> Result<()> {
        for (path, digest) in self.pins() {
            relative(path)?;
            if path.len() > 512 || path.chars().any(char::is_control) || !exact_digest(digest) {
                return Err(error(
                    "invalid_mod",
                    "context artifacts require bounded paths and exact SHA-256 pins",
                ));
            }
        }
        if self.source.trim().is_empty()
            || self.source.len() > 512
            || self.source.chars().any(char::is_control)
        {
            return Err(error(
                "invalid_mod",
                "a context provider requires a bounded pinned source",
            ));
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Rules {
    pub files: Vec<String>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Style {
    pub file: String,
}
/// Immutable on-demand inputs, never an installation or execution recipe.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SkillEntry {
    pub name: String,
    pub entrypoint: String,
    #[serde(default)]
    pub helpers: Vec<String>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Skills {
    pub files: std::collections::BTreeMap<String, String>,
    pub entries: Vec<SkillEntry>,
}
impl Skills {
    fn validate(&self) -> Result<()> {
        if self.entries.is_empty() || self.entries.len() > 64 || self.files.len() >= FILE_LIMIT {
            return Err(error("invalid_mod", "skills require 1–64 entries and at most 127 pinned files"));
        }
        for (path, digest) in &self.files {
            relative(path)?;
            if path == "mod.toml" || path.len() > 512 || path.chars().any(char::is_control) || !exact_digest(digest) {
                return Err(error("invalid_mod", "skill files require bounded relative paths and exact SHA-256 pins"));
            }
        }
        let mut names = std::collections::BTreeSet::new();
        let mut entrypoints = std::collections::BTreeSet::new();
        let mut helpers = std::collections::BTreeSet::new();
        for entry in &self.entries {
            if entry.name.is_empty() || entry.name.len() > 64
                || !entry.name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                || !names.insert(&entry.name)
            {
                return Err(error("invalid_mod", "skill names must be distinct bounded lower-case identifiers"));
            }
            relative(&entry.entrypoint)?;
            let expected = format!("skills/{}/SKILL.md", entry.name);
            if entry.entrypoint != expected || !self.files.contains_key(&entry.entrypoint)
                || !entrypoints.insert(&entry.entrypoint)
            {
                return Err(error("invalid_mod", "each skill requires its own pinned skills/name/SKILL.md entrypoint"));
            }
            for helper in &entry.helpers {
                relative(helper)?;
                if !helper.starts_with(&format!("skills/{}/", entry.name))
                    || !self.files.contains_key(helper) || !helpers.insert(helper)
                {
                    return Err(error("invalid_mod", "skill helpers must be distinct pinned files within their skill directory"));
                }
            }
        }
        if helpers.iter().any(|helper| entrypoints.contains(helper)) {
            return Err(error("invalid_mod", "a skill entrypoint cannot also be an executable helper"));
        }
        Ok(())
    }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub version: String,
    pub summary: String,
    /// Schema 1 and 2: a free-text label. Schema 3 has none: its sources are `[sources]`.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub source: String,
    pub homepage: Option<String>,
    pub rules: Option<Rules>,
    pub style: Option<Style>,
    pub tools: Option<toml::Value>,
    pub hooks: Option<toml::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<ContextProvider>,
    pub program: Option<Program>,
    pub programs: Option<toml::Value>,
    pub limits: Option<toml::Value>,
    pub harness_options: Option<toml::Value>,
    pub skills: Option<Skills>,
    /// Where the mod is on by default: "agents", "overseer" and/or "watchers" (agents when absent).
    /// Every mod keeps its own switch for each of these; this only sets the starting state.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub defaults: Option<Defaults>,
    /// Schema 2: grants a mod's programs need beyond their sandbox, shown at install.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permissions: Option<Permissions>,
    /// Schema 3: the pinned sources the steps take files from (docs/rfcs/mods-recipes.md).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sources: Option<std::collections::BTreeMap<String, super::sources::SourceSpec>>,
    /// Schema 3: at most one build (validated; installing one waits for its build kind).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build: Option<toml::Value>,
}
#[derive(Clone, Debug, Deserialize, Serialize, Default)]
#[serde(deny_unknown_fields)]
pub struct Permissions {
    /// Absolute (or `~/`) paths a program may read. Nothing else outside its scratch folder.
    #[serde(default)]
    pub files: Vec<String>,
    #[serde(default)]
    pub network: bool,
    /// Schema 3: "snapshot" gives the mod's programs a private read-only copy of the workspace.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
}
#[derive(Clone, Debug, Deserialize, Serialize, Default)]
#[serde(deny_unknown_fields)]
pub struct Defaults {
    #[serde(default)]
    pub applies: Vec<String>,
}

pub fn relative(path: &str) -> Result<()> {
    if path.is_empty()
        || path.contains('\\')
        || !Path::new(path)
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
    {
        return Err(error(
            "invalid_mod",
            "mod paths must be relative and cannot escape the bundle",
        ));
    }
    Ok(())
}
pub fn parse(bytes: &[u8]) -> Result<Manifest> {
    if bytes.len() > MANIFEST_LIMIT {
        return Err(error("invalid_mod", "manifest exceeds 64 KiB"));
    }
    let s =
        std::str::from_utf8(bytes).map_err(|_| error("invalid_mod", "manifest must be UTF-8"))?;
    // Legacy build/launch declarations are still unsupported, not execution
    // authority. Detect them without reflecting arbitrary field values.
    if let Ok(raw) = toml::from_str::<toml::Value>(s) {
        if raw
            .get("program")
            .and_then(toml::Value::as_table)
            .is_some_and(|p| {
                p.keys().any(|k| {
                    ![
                        "artifact",
                        "sha256",
                        "source",
                        "recipe",
                        "permission_profile",
                        "dependencies",
                    ]
                    .contains(&k.as_str())
                })
            })
        {
            return Err(error(
                "unsupported_mod",
                "program build steps and custom launch fields are unsupported",
            ));
        }
    }
    let m: Manifest = toml::from_str(s).map_err(|e: toml::de::Error| {
        // Display quotes source lines; message() can quote decoded field values.
        // Neither belongs in a public RPC error. Keep only safe source location.
        let location = e
            .span()
            .and_then(|span| s.get(..span.start))
            .map(|prefix| {
                let line = prefix.bytes().filter(|b| *b == b'\n').count() + 1;
                let column = prefix.rsplit('\n').next().unwrap_or("").chars().count() + 1;
                format!(" at line {line}, column {column}")
            })
            .unwrap_or_default();
        error(
            "invalid_mod",
            format!("invalid mod manifest{location}; check TOML syntax and declared field types"),
        )
    })?;
    if !(1..=3).contains(&m.schema_version) {
        return Err(error("unsupported_mod", "unsupported mod schema version"));
    }
    if m.id.is_empty()
        || m.id.len() > 64
        || !m
            .id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err(error(
            "invalid_mod",
            "id must contain 1–64 lower-case letters, digits or hyphens",
        ));
    }
    if m.version.trim().is_empty() || m.version.len() > 32 || m.name.trim().is_empty() {
        return Err(error(
            "invalid_mod",
            "name and a 1–32 byte version are required",
        ));
    }
    if m.schema_version != 3 && (m.sources.is_some() || m.build.is_some()
        || m.permissions.as_ref().is_some_and(|p| p.workspace.is_some())) {
        return Err(error("unsupported_mod", "sources, a build and the workspace grant belong to schema 3"));
    }
    if m.schema_version == 3 {
        // A recipe over pinned sources: hook steps, [sources] and at most one [build].
        if m.rules.is_some() || m.style.is_some() || m.skills.is_some() || m.context.is_some()
            || m.program.is_some() || m.tools.is_some() || m.programs.is_some()
            || m.limits.is_some() || m.harness_options.is_some()
        {
            return Err(error("unsupported_mod", "a schema 3 mod is a recipe of hooks, sources and a build; rules, style, skills, context and program sections belong to schema 1"));
        }
        if !m.source.is_empty() {
            return Err(error("invalid_mod", "source: a schema 3 mod names its sources in [sources]"));
        }
        let sources = m.sources.clone().unwrap_or_default();
        super::sources::validate_specs(&sources)?;
        if let Some(build) = &m.build {
            super::sources::validate_build(build, &sources)?;
        }
        if let Some(w) = m.permissions.as_ref().and_then(|p| p.workspace.as_deref()) {
            if w != "snapshot" {
                return Err(error("invalid_mod", "permissions.workspace is \"snapshot\""));
            }
        }
        let hooks = m.hooks.as_ref().ok_or_else(|| error("invalid_mod", "a schema 3 mod needs [hooks]"))?;
        super::hooks::validate_recipe(hooks, m.permissions.as_ref(), &sources, m.build.is_some(),
            m.permissions.as_ref().is_some_and(|p| p.workspace.is_some()))?;
        return Ok(m);
    }
    if m.schema_version == 2 {
        // Mods v2: hook steps only. Legacy kinds keep their schema-1 sections.
        if m.rules.is_some() || m.style.is_some() || m.skills.is_some() || m.context.is_some()
            || m.program.is_some() || m.tools.is_some() || m.programs.is_some()
            || m.limits.is_some() || m.harness_options.is_some()
        {
            return Err(error("unsupported_mod", "a schema 2 mod declares hooks; rules, style, skills, context and program sections belong to schema 1"));
        }
        let hooks = m.hooks.as_ref().ok_or_else(|| error("invalid_mod", "a schema 2 mod needs [hooks]"))?;
        super::hooks::validate(hooks, m.permissions.as_ref())?;
        return Ok(m);
    }
    if m.permissions.is_some() {
        return Err(error("unsupported_mod", "permissions belong to schema 2 hook mods"));
    }
    if m.tools.is_some()
        || m.hooks.is_some()
        || m.programs.is_some()
        || m.limits.is_some()
        || m.harness_options.is_some()
    {
        return Err(error(
            "unsupported_mod",
            "tools, hooks, multiple programs, limits and harness options are unsupported",
        ));
    }
    let mut files = m
        .rules
        .as_ref()
        .map(|r| r.files.clone())
        .unwrap_or_default();
    if let Some(style) = &m.style {
        files.push(style.file.clone());
    }
    if files.is_empty() && m.program.is_none() && m.context.is_none() && m.skills.is_none() {
        return Err(error(
            "invalid_mod",
            "a mod needs rules, style, pinned skills, a pinned context provider or a pinned program",
        ));
    }
    if let Some(skills) = &m.skills {
        skills.validate()?;
        if !files.is_empty() || m.program.is_some() || m.context.is_some() {
            return Err(error("unsupported_mod", "a skill bundle is separate from text, context and result-transformer recipes"));
        }
    }
    if m.program.is_some() && m.context.is_some() {
        return Err(error(
            "unsupported_mod",
            "one mod cannot own both context-provider and result-transformer executable pieces",
        ));
    }
    let mut seen = std::collections::BTreeSet::new();
    for file in files {
        relative(&file)?;
        if file == "mod.toml" || !seen.insert(file) {
            return Err(error(
                "invalid_mod",
                "text files must be distinct from each other and the manifest",
            ));
        }
    }
    if let Some(program) = &m.program {
        program.validate()?;
        for (file, _) in program.pins() {
            if file == "mod.toml" || !seen.insert(file.to_string()) {
                return Err(error(
                    "invalid_mod",
                    "program artifacts must be distinct from text, manifest and each other",
                ));
            }
        }
    }
    if let Some(context) = &m.context {
        context.validate()?;
        for (file, _) in context.pins() {
            if file == "mod.toml" || !seen.insert(file.to_string()) {
                return Err(error(
                    "invalid_mod",
                    "context artifacts must be distinct from text, manifest and each other",
                ));
            }
        }
    }
    Ok(m)
}
