//! Platform boundary for filesystem locations. Everything platform-specific about
//! where Overseer keeps state lives here so Linux support only touches this module.

use std::path::{Path, PathBuf};

fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"))
}

/// Root for durable state (database, run directories, worktrees, profiles).
/// `OVERSEER_HOME` overrides the platform default (used by tests and fixtures).
pub fn data_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("OVERSEER_HOME") {
        return PathBuf::from(dir);
    }
    #[cfg(test)]
    return unit_test_data_dir();
    #[cfg(not(test))]
    {
        refuse_standard_from_a_build();
        standard_data_dir()
    }
}

/// The unit tests' own data folder (one per test process), never the real one.
#[cfg(test)]
fn unit_test_data_dir() -> PathBuf {
    static DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    DIR.get_or_init(|| {
        let dir = std::env::temp_dir().join(format!("overseerd-unit-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        dir
    }).clone()
}

/// A build straight out of a Cargo target folder (every test daemon and everything it starts)
/// never falls back to the real user's standard data folder, which is the owner's production:
/// a process that lost `OVERSEER_HOME` stops here instead of writing there. Production runs
/// deployed copies (scripts/deploy) and dev daemons set `OVERSEER_HOME`; a temporary HOME (the
/// deploy and dev tests' stand-in production) is not the real one and stays allowed.
fn refuse_standard_from_a_build() {
    if cargo_build() && real_home().is_some_and(|real| real == home()) {
        panic!("{} is a build from a Cargo target folder and would use the real data folder {}: set OVERSEER_HOME",
            std::env::current_exe().map(|p| p.display().to_string()).unwrap_or_default(),
            standard_data_dir().display());
    }
}

/// The executable sits in a Cargo profile folder (`target/debug`) or under it (`deps`, `build/<package>/<hash>/out`).
pub fn cargo_build() -> bool {
    let Ok(exe) = std::env::current_exe() else { return false };
    exe.ancestors().skip(1).take(5).any(|dir| in_cargo_profile(dir))
}

/// Cargo's marks in a profile folder: its lock file, or `.fingerprint` (the older layout).
fn in_cargo_profile(dir: &Path) -> bool {
    dir.join(".cargo-lock").is_file() || dir.join(".fingerprint").is_dir()
}

/// The user's home as the system records it, whatever `HOME` says.
fn real_home() -> Option<PathBuf> {
    unsafe {
        let entry = libc::getpwuid(libc::getuid());
        if entry.is_null() || (*entry).pw_dir.is_null() { return None; }
        Some(PathBuf::from(std::ffi::CStr::from_ptr((*entry).pw_dir).to_string_lossy().into_owned()))
    }
}

pub fn mods_dir() -> PathBuf { data_dir().join("mods") }

/// The standard (production) data folder: the platform default, whatever `OVERSEER_HOME` says.
pub fn standard_data_dir() -> PathBuf {
    if cfg!(target_os = "macos") {
        home().join("Library/Application Support/Overseer")
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home().join(".local/share"))
            .join("overseer")
    }
}

/// Directory holding the control socket. Owner-only (0700).
pub fn runtime_dir() -> PathBuf {
    if std::env::var_os("OVERSEER_HOME").is_some() || cfg!(test) {
        return data_dir().join("run");
    }
    refuse_standard_from_a_build();
    standard_runtime_dir()
}

fn standard_runtime_dir() -> PathBuf {
    if cfg!(target_os = "linux") {
        if let Some(dir) = std::env::var_os("XDG_RUNTIME_DIR") {
            return PathBuf::from(dir).join("overseer");
        }
    }
    standard_data_dir().join("run")
}

/// The per-user folder for sockets whose preferred path is too long.
pub fn fallback_socket_dir() -> PathBuf {
    let uid = unsafe { libc::getuid() };
    PathBuf::from(format!("/tmp/overseer-{uid}"))
}

/// Unix socket paths are limited to ~104 bytes on macOS. Long state directories
/// fall back to a per-user private directory keyed by the state directory.
fn socket_in(runtime: &Path, data: &Path, name: &str) -> PathBuf {
    let preferred = runtime.join(name);
    if preferred.as_os_str().len() < 100 {
        return preferred;
    }
    let key = crate::daemon::fingerprint(&data.display().to_string());
    fallback_socket_dir().join(format!("{}-{name}", &key[..8]))
}

pub fn short_socket(name: &str) -> PathBuf {
    let path = socket_in(&runtime_dir(), &data_dir(), name);
    if path.starts_with(fallback_socket_dir()) {
        let _ = ensure_private_dir(&fallback_socket_dir());
    }
    path
}

pub fn socket_path() -> PathBuf {
    std::env::var_os("OVERSEER_SOCKET").map(PathBuf::from).unwrap_or_else(|| short_socket("overseerd.sock"))
}

/// The standard (production) daemon's socket, whatever `OVERSEER_HOME` and `OVERSEER_SOCKET` say.
pub fn standard_socket_path() -> PathBuf {
    socket_in(&standard_runtime_dir(), &standard_data_dir(), "overseerd.sock")
}

// ------------------------------------------------------------------ dev instances (AC-212)

/// The file next to a dev build's binaries that marks them dev (`scripts/dev` writes it).
pub use overseer_shared::instance::DEV_MARKER;

/// This daemon's dev instance (`OVERSEER_INSTANCE=dev-<name>`), or None for the standard one.
pub fn instance() -> Option<String> {
    std::env::var("OVERSEER_INSTANCE").ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

/// The dev marker file next to this binary, if any (its content: the instance name).
fn marker_instance() -> Option<String> {
    overseer_shared::instance::read_marker(&std::env::current_exe().ok()?)
}

/// `dev-` then 1-32 of `[a-z0-9-]`, starting with a letter or digit.
pub fn valid_instance(name: &str) -> bool {
    let Some(rest) = name.strip_prefix("dev-") else { return false };
    !rest.is_empty() && rest.len() <= 32 && rest.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') && !rest.starts_with('-')
}

/// A path compared the way the file system sees it (`/tmp` and `/private/tmp` are one folder).
fn resolved(p: &Path) -> PathBuf {
    if let Ok(real) = std::fs::canonicalize(p) {
        return real;
    }
    match (p.parent(), p.file_name()) {
        (Some(parent), Some(name)) => resolved(parent).join(name),
        _ => p.to_path_buf(),
    }
}

/// True for a dev or test daemon: one whose `OVERSEER_HOME` is not the standard data folder.
pub fn separate_instance() -> bool {
    std::env::var_os("OVERSEER_HOME").is_some_and(|dir| resolved(Path::new(&dir)) != resolved(&standard_data_dir()))
}

/// The folder that stands in for the Mac's home for the desktop-linked logins (~/.codex, ~/.claude,
/// OpenCode's XDG folders): `OVERSEER_SYSTEM_HOME`, which the standalone app's private daemon sets
/// to an empty folder so it never sees the Mac's logins, or a test's fixture home
/// (`OVERSEER_TEST_SYSTEM_HOME`, test builds only).
pub fn system_home_override() -> Option<std::ffi::OsString> {
    std::env::var_os("OVERSEER_SYSTEM_HOME").filter(|dir| !dir.is_empty())
        .or_else(|| crate::test_hooks::var_os("OVERSEER_TEST_SYSTEM_HOME"))
}

/// The built-in Antigravity account's home in a dev daemon: the folder it was given
/// (`OVERSEER_ANTIGRAVITY_HOME`). None means this Mac's own agy sign-in, as production uses.
pub fn system_antigravity_home() -> Option<PathBuf> {
    std::env::var_os("OVERSEER_ANTIGRAVITY_HOME").filter(|dir| !dir.is_empty()).map(PathBuf::from)
}

/// The desktop OpenCode login's folders, as the environment a harness gets. Production uses the
/// Mac's own (the daemon's HOME and XDG folders: nothing is set). A dev or test daemon never does,
/// the way Claude's and Codex's logins work there: it uses the folder it was given
/// (`OVERSEER_OPENCODE_HOME`, as `scripts/dev up --vault` sets), the fixture desktop home
/// (`OVERSEER_TEST_SYSTEM_HOME`), XDG folders it was started with, or else a folder in its own data.
pub fn system_opencode_env() -> std::collections::BTreeMap<String, String> {
    // One folder holds all of it, laid out like a managed OpenCode profile. OpenCode also reads
    // HOME-level configuration, so HOME moves with it.
    const OWN: [(&str, &str); 5] = [("HOME", ""), ("XDG_CONFIG_HOME", "config"), ("XDG_DATA_HOME", "data"), ("XDG_STATE_HOME", "state"), ("XDG_CACHE_HOME", "cache")];
    // The fixture desktop home, with OpenCode's default layout under it.
    const DESKTOP: [(&str, &str); 5] = [("HOME", ""), ("XDG_CONFIG_HOME", ".config"), ("XDG_DATA_HOME", ".local/share"), ("XDG_STATE_HOME", ".local/state"), ("XDG_CACHE_HOME", ".cache")];
    // The instance's own folders are made; the fixture desktop home is used as it is.
    let (root, layout, make) = if let Some(dir) = std::env::var_os("OVERSEER_OPENCODE_HOME").filter(|dir| !dir.is_empty()) {
        (PathBuf::from(dir), OWN, true)
    } else if let Some(sys) = crate::paths::system_home_override() {
        (PathBuf::from(sys), DESKTOP, false)
    } else if separate_instance() && std::env::var_os("XDG_CONFIG_HOME").is_none() && std::env::var_os("XDG_DATA_HOME").is_none() {
        (data_dir().join("logins/opencode"), OWN, true)
    } else {
        return std::collections::BTreeMap::new();
    };
    layout.iter().map(|(key, sub)| {
        let dir = if sub.is_empty() { root.clone() } else { root.join(sub) };
        if make { let _ = ensure_private_dir(&dir); }
        (key.to_string(), dir.display().to_string())
    }).collect()
}

/// A dev daemon never opens the standard instance (AC-212). Standard daemons pass (Ok(None));
/// a dev one passes (Ok(Some(instance))) only with its own data folder and socket.
pub fn dev_guard() -> Result<Option<String>, String> {
    let env = instance();
    let file = marker_instance();
    let name = match (&env, &file) {
        (None, None) => return Ok(None),
        (None, Some(f)) => return Err(format!("this overseerd is a dev build (its {DEV_MARKER} file says {f:?}); start it with OVERSEER_INSTANCE={f} and its own OVERSEER_HOME (scripts/dev up), never as the standard Overseer")),
        (Some(e), Some(f)) if e != f => return Err(format!("OVERSEER_INSTANCE={e} does not match this dev build's {DEV_MARKER} file ({f})")),
        (Some(e), _) => e.clone(),
    };
    if !valid_instance(&name) {
        return Err(format!("OVERSEER_INSTANCE={name:?} is not a dev instance name (dev-<name>, lower-case letters, digits and hyphens)"));
    }
    if std::env::var_os("OVERSEER_HOME").is_none() {
        return Err(format!("dev instance {name} needs its own OVERSEER_HOME; it never opens the standard data folder"));
    }
    if resolved(&data_dir()) == resolved(&standard_data_dir()) {
        return Err(format!("dev instance {name} refuses the standard data folder {}", standard_data_dir().display()));
    }
    let socket = resolved(&socket_path());
    if socket == resolved(&standard_socket_path()) {
        return Err(format!("dev instance {name} refuses the standard socket {}", standard_socket_path().display()));
    }
    if socket.starts_with(resolved(&fallback_socket_dir())) {
        return Err(format!("dev instance {name} refuses a socket in the standard socket folder {}; set OVERSEER_SOCKET inside its own folder", fallback_socket_dir().display()));
    }
    Ok(Some(name))
}

pub fn db_path() -> PathBuf {
    data_dir().join("overseer.sqlite")
}

pub fn learning_db_path(database: &std::path::Path) -> PathBuf {
    let mut name = database.as_os_str().to_os_string();
    name.push(".learning");
    PathBuf::from(name)
}

pub fn runs_dir() -> PathBuf {
    data_dir().join("runs")
}

pub fn worktrees_dir() -> PathBuf {
    data_dir().join("worktrees")
}

/// The file in a project's worktree folder that names the repository it belongs to (its Git
/// common directory), so two different repositories with the same name never share a folder.
pub const PROJECT_MARKER: &str = ".overseer-project";

/// Where a project's agent worktrees go: `worktrees/<project-name>/<worktree-name>`. The project
/// folder is the repository's own name; a second, different repository with the same name gets
/// `<project-name>-<8 hex of its common directory>` instead (the folder name Overseer used for
/// every project before, so an older folder of that repository is simply reused). Worktrees made
/// before this layout keep their recorded paths and are never moved.
pub fn project_worktrees_dir(repo: &Path, common_dir: &str) -> std::io::Result<PathBuf> {
    project_worktrees_dir_in(&worktrees_dir(), repo, common_dir)
}

/// The project's name: the folder holding its `.git` (so a start from inside a worktree still
/// names the project), else the repository folder's own name.
pub fn project_name(repo: &Path, common_dir: &str) -> String {
    crate::git::main_checkout(repo, Path::new(common_dir))
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .filter(|n| !n.is_empty() && n != "." && n != "..")
        .unwrap_or_else(|| "repo".into())
}

pub fn project_worktrees_dir_in(root: &Path, repo: &Path, common_dir: &str) -> std::io::Result<PathBuf> {
    use std::io::Write;
    let name = project_name(repo, common_dir);
    let plain = root.join(&name);
    std::fs::create_dir_all(&plain)?;
    let marker = plain.join(PROJECT_MARKER);
    let owner = |marker: &Path| -> std::io::Result<Option<String>> {
        // A claim being written by another start: read again for a moment.
        for _ in 0..50 {
            match std::fs::read_to_string(marker) {
                Ok(text) if !text.is_empty() => return Ok(Some(text)),
                Ok(_) => std::thread::sleep(std::time::Duration::from_millis(10)),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(e) => return Err(e),
            }
        }
        Ok(Some(String::new()))
    };
    let claim = |marker: &Path| -> std::io::Result<bool> {
        match std::fs::OpenOptions::new().write(true).create_new(true).open(marker) {
            Ok(mut f) => { f.write_all(common_dir.as_bytes())?; Ok(true) }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
            Err(e) => Err(e),
        }
    };
    let ours = match owner(&marker)? {
        Some(text) => text == common_dir,
        // Unclaimed: only an empty folder is taken (anything else in it is not known to be ours).
        None => std::fs::read_dir(&plain)?.next().is_none() && (claim(&marker)? || owner(&marker)?.as_deref() == Some(common_dir)),
    };
    if ours {
        return Ok(plain);
    }
    let hash: String = {
        use sha2::{Digest, Sha256};
        format!("{:x}", Sha256::digest(common_dir.as_bytes()))[..8].to_string()
    };
    let suffixed = root.join(format!("{name}-{hash}"));
    std::fs::create_dir_all(&suffixed)?;
    let _ = claim(&suffixed.join(PROJECT_MARKER))?;
    Ok(suffixed)
}

pub fn profiles_dir() -> PathBuf {
    data_dir().join("profiles")
}

pub fn log_path() -> PathBuf {
    data_dir().join("overseerd.log")
}

/// Create a directory (and parents) readable only by the current user.
pub fn ensure_private_dir(path: &std::path::Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::create_dir_all(path)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
}

/// Writes a file whole or not at all: `fill` writes a new temporary file beside it (tempfile),
/// which is synced with `mode` and moved into place, then the folder is synced. With
/// `replace` false an existing file is never overwritten.
pub fn write_atomic(
    path: &Path,
    mode: u32,
    replace: bool,
    fill: impl FnOnce(&mut std::fs::File) -> anyhow::Result<()>,
) -> anyhow::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let dir = path.parent().filter(|d| !d.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    fill(file.as_file_mut())?;
    file.as_file().set_permissions(std::fs::Permissions::from_mode(mode))?;
    file.as_file().sync_all()?;
    if replace {
        file.persist(path)?;
    } else {
        file.persist_noclobber(path)?;
    }
    std::fs::File::open(dir)?.sync_all()?;
    Ok(())
}

/// `write_atomic` of the whole of `bytes`, replacing the file.
pub fn write_bytes_atomic(path: &Path, bytes: &[u8], mode: u32) -> anyhow::Result<()> {
    use std::io::Write;
    write_atomic(path, mode, true, |f| Ok(f.write_all(bytes)?))
}

#[cfg(test)]
mod project_worktrees_tests {
    use super::*;

    fn repo(root: &Path, parent: &str, name: &str) -> (PathBuf, String) {
        let repo = root.join(parent).join(name);
        (repo.clone(), repo.join(".git").display().to_string())
    }

    #[test]
    fn a_project_gets_a_folder_named_after_it() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("worktrees");
        let (web, web_git) = repo(tmp.path(), "clients", "web-app");
        let dir = project_worktrees_dir_in(&root, &web, &web_git).unwrap();
        assert_eq!(dir, root.join("web-app"));
        assert_eq!(std::fs::read_to_string(dir.join(PROJECT_MARKER)).unwrap(), web_git);
        // The same repository again, and from inside one of its worktrees: the same folder.
        assert_eq!(project_worktrees_dir_in(&root, &web, &web_git).unwrap(), dir);
        let inside = dir.join("agents-fix-login");
        assert_eq!(project_worktrees_dir_in(&root, &inside, &web_git).unwrap(), dir);
    }

    #[test]
    fn a_second_repository_with_the_same_name_gets_a_suffix() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("worktrees");
        let (a, a_git) = repo(tmp.path(), "clients", "web-app");
        let (b, b_git) = repo(tmp.path(), "personal", "web-app");
        let first = project_worktrees_dir_in(&root, &a, &a_git).unwrap();
        let second = project_worktrees_dir_in(&root, &b, &b_git).unwrap();
        assert_eq!(first, root.join("web-app"));
        assert_ne!(second, first);
        let name = second.file_name().unwrap().to_str().unwrap().to_string();
        assert!(name.starts_with("web-app-") && name.len() == "web-app-".len() + 8, "{name}");
        // Each keeps its own folder on every later start.
        assert_eq!(project_worktrees_dir_in(&root, &a, &a_git).unwrap(), first);
        assert_eq!(project_worktrees_dir_in(&root, &b, &b_git).unwrap(), second);
        assert_eq!(std::fs::read_to_string(second.join(PROJECT_MARKER)).unwrap(), b_git);
    }

    #[test]
    fn an_older_folder_is_left_where_it_is_and_reused_for_a_suffix() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("worktrees");
        let (a, a_git) = repo(tmp.path(), "clients", "web-app");
        let (b, b_git) = repo(tmp.path(), "personal", "web-app");
        // Before this layout: worktrees/<name>-<hash>/agents-…, recorded by absolute path.
        let hash = |g: &str| { use sha2::{Digest, Sha256}; format!("{:x}", Sha256::digest(g.as_bytes()))[..8].to_string() };
        let old_b = root.join(format!("web-app-{}", hash(&b_git))).join("agents-old-task");
        std::fs::create_dir_all(&old_b).unwrap();
        std::fs::write(old_b.join("file"), "kept").unwrap();
        // A folder named after the project that is not empty and not claimed is not taken.
        std::fs::create_dir_all(root.join("web-app").join("something")).unwrap();
        let a_dir = project_worktrees_dir_in(&root, &a, &a_git).unwrap();
        assert_eq!(a_dir, root.join(format!("web-app-{}", hash(&a_git))));
        let b_dir = project_worktrees_dir_in(&root, &b, &b_git).unwrap();
        assert_eq!(b_dir, old_b.parent().unwrap(), "the older folder of the same repository is reused");
        assert_eq!(std::fs::read_to_string(old_b.join("file")).unwrap(), "kept", "nothing is moved");
    }
}
