//! The owner's own Claude Code skills, served by Overseer when one of them has versions. The agent
//! gets a config folder in Overseer's data folder that links every entry of the account's own
//! folder unchanged except `skills/`, where a skill with versions is a folder of links whose
//! SKILL.md is the version this agent's turn was given. The owner's folders are never written; the login is the
//! account's own Keychain item (`CLAUDE_SECURESTORAGE_CONFIG_DIR`).
use anyhow::Result;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};

/// Points `link` at `target`, replacing only a link Overseer made.
fn link(target: &Path, link: &Path) -> Result<()> {
    if std::fs::read_link(link).ok().as_deref() == Some(target) {
        return Ok(());
    }
    match std::fs::symlink_metadata(link) {
        Ok(meta) if meta.file_type().is_symlink() => std::fs::remove_file(link)?,
        // A real entry the tool made here itself stays.
        Ok(_) => return Ok(()),
        Err(_) => {}
    }
    symlink(target, link)?;
    Ok(())
}

fn entries(dir: &Path) -> Vec<(String, PathBuf)> {
    let mut out: Vec<_> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| Some((e.file_name().to_str()?.to_string(), e.path())))
        .collect();
    out.sort();
    out
}

/// The skills in the account's own folder that have versions.
fn versioned(data: &Path, account: &Path) -> Vec<String> {
    entries(&account.join("skills"))
        .into_iter()
        .filter(|(name, path)| {
            path.join("SKILL.md").is_file() && super::versions::load(data, name).is_some()
        })
        .map(|(name, _)| name)
        .collect()
}

/// The launch environment for a Claude Code agent whose own settings are on: unchanged unless a
/// skill in the account's folder has versions. `desktop` is the desktop login with no
/// `CLAUDE_CONFIG_DIR` (Claude Code then keeps its state in `~/.claude.json`).
pub fn claude_env(
    store: &crate::store::Store,
    data: &Path,
    account: &Path,
    desktop: bool,
    run: &str,
    turn: &str,
) -> Result<Option<BTreeMap<String, String>>> {
    let versioned = versioned(data, account);
    if versioned.is_empty() {
        return Ok(None);
    }
    let key = format!(
        "{:x}",
        Sha256::digest(account.display().to_string().as_bytes())
    );
    // One folder per agent, so each agent's turn has its own version of each skill.
    let served = data
        .join("served-config/claude")
        .join(format!("{run}-{}", &key[..8]));
    crate::paths::ensure_private_dir(&served.join("skills"))?;
    for (name, path) in entries(account) {
        if name != "skills" {
            link(&path, &served.join(&name))?;
        }
    }
    // With no CLAUDE_CONFIG_DIR, Claude Code keeps its state beside the folder: ~/.claude.json.
    let state = account.parent().map(|home| home.join(".claude.json"));
    if let Some(state) = state.filter(|state| desktop && state.is_file()) {
        link(&state, &served.join(".claude.json"))?;
    }
    let own = entries(&account.join("skills"));
    for (name, _) in entries(&served.join("skills")) {
        if !own.iter().any(|(n, _)| *n == name) {
            let path = served.join("skills").join(&name);
            // Only what Overseer made: links, and folders of links with a served SKILL.md.
            if std::fs::symlink_metadata(&path).is_ok_and(|m| m.file_type().is_symlink()) {
                std::fs::remove_file(&path)?;
            }
        }
    }
    for (name, path) in own {
        let target = served.join("skills").join(&name);
        if !versioned.contains(&name) {
            link(&path, &target)?;
            continue;
        }
        if std::fs::symlink_metadata(&target).is_ok_and(|m| m.file_type().is_symlink()) {
            std::fs::remove_file(&target)?;
        }
        std::fs::create_dir_all(&target)?;
        for (file, source) in entries(&path) {
            if file != "SKILL.md" {
                link(&source, &target.join(&file))?;
            }
        }
        let own = std::fs::read_to_string(path.join("SKILL.md"))?;
        let text = super::versions::assign(store, data, &name, run, turn, &target, &own)?;
        crate::paths::write_bytes_atomic(&target.join("SKILL.md"), text.as_bytes(), 0o600)?;
    }
    let mut env = BTreeMap::new();
    env.insert("CLAUDE_CONFIG_DIR".into(), served.display().to_string());
    // The Keychain item Claude Code names after the config folder stays the account's own: empty
    // means the desktop login's item, as with no CLAUDE_CONFIG_DIR.
    env.insert(
        "CLAUDE_SECURESTORAGE_CONFIG_DIR".into(),
        if desktop {
            String::new()
        } else {
            account.display().to_string()
        },
    );
    Ok(Some(env))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> crate::store::Store {
        crate::store::Store::open(Path::new(":memory:")).unwrap()
    }

    fn skill(root: &Path, name: &str, body: &str) {
        std::fs::create_dir_all(root.join(name).join("scripts")).unwrap();
        std::fs::write(
            root.join(name).join("SKILL.md"),
            format!("---\nname: {name}\ndescription: d\n---\n{body}\n"),
        )
        .unwrap();
        std::fs::write(root.join(name).join("scripts/run"), "echo").unwrap();
    }

    fn snapshot(dir: &Path) -> Vec<(PathBuf, Vec<u8>)> {
        let mut out = vec![];
        let mut stack = vec![dir.to_path_buf()];
        while let Some(d) = stack.pop() {
            for (_, p) in entries(&d) {
                if p.is_dir() {
                    stack.push(p)
                } else {
                    out.push((p.clone(), std::fs::read(&p).unwrap()))
                }
            }
        }
        out.sort();
        out
    }

    #[test]
    fn without_versions_the_launch_is_unchanged() {
        let (t, store) = (tempfile::tempdir().unwrap(), store());
        let account = t.path().join("acct");
        skill(&account.join("skills"), "plain-skill", "PLAIN");
        assert!(
            claude_env(&store, &t.path().join("data"), &account, true, "r1", "t1")
                .unwrap()
                .is_none()
        );
        assert!(!t.path().join("data/served-config").exists());
    }

    #[test]
    fn a_versioned_skill_is_served_and_everything_else_is_linked_unchanged() {
        let (t, store) = (tempfile::tempdir().unwrap(), store());
        let (data, home) = (t.path().join("data"), t.path().join("home"));
        let account = home.join(".claude");
        skill(&account.join("skills"), "plain-skill", "PLAIN");
        skill(&account.join("skills"), "rotating-skill", "OWN");
        std::fs::write(account.join("settings.json"), "{}").unwrap();
        std::fs::write(account.join("CLAUDE.md"), "rules").unwrap();
        std::fs::create_dir_all(account.join("projects")).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(home.join(".claude.json"), "{}").unwrap();
        let before = snapshot(&account);
        super::super::versions::add(&data, "rotating-skill", "SECOND", None).unwrap();

        let env = claude_env(&store, &data, &account, true, "r1", "t1")
            .unwrap()
            .unwrap();
        let served = PathBuf::from(&env["CLAUDE_CONFIG_DIR"]);
        assert_eq!(
            env["CLAUDE_SECURESTORAGE_CONFIG_DIR"], "",
            "the desktop login's own Keychain item"
        );
        for name in ["settings.json", "CLAUDE.md", "projects"] {
            assert_eq!(
                std::fs::read_link(served.join(name)).unwrap(),
                account.join(name)
            );
        }
        assert_eq!(
            std::fs::read_link(served.join(".claude.json")).unwrap(),
            home.join(".claude.json")
        );
        assert_eq!(
            std::fs::read_link(served.join("skills/plain-skill")).unwrap(),
            account.join("skills/plain-skill")
        );
        assert_eq!(
            std::fs::read_link(served.join("skills/rotating-skill/scripts")).unwrap(),
            account.join("skills/rotating-skill/scripts")
        );
        assert!(
            std::fs::read_to_string(served.join("skills/rotating-skill/SKILL.md"))
                .unwrap()
                .ends_with("OWN\n")
        );
        let dir = served.join("skills/rotating-skill");
        super::super::versions::record_use(
            &store,
            &data,
            &dir,
            Some("OWN\n"),
            &serde_json::json!({}),
        )
        .unwrap();
        super::super::versions::finish_turn(&store, &data, "r1", &|_| None).unwrap();
        // The next agent's turn has its own folder with the next version; the first keeps its own.
        let next = claude_env(&store, &data, &account, true, "r2", "t2")
            .unwrap()
            .unwrap();
        let next = PathBuf::from(&next["CLAUDE_CONFIG_DIR"]);
        assert_ne!(next, served);
        assert!(
            std::fs::read_to_string(next.join("skills/rotating-skill/SKILL.md"))
                .unwrap()
                .ends_with("SECOND")
        );
        assert!(
            std::fs::read_to_string(served.join("skills/rotating-skill/SKILL.md"))
                .unwrap()
                .ends_with("OWN\n")
        );
        assert_eq!(
            snapshot(&account),
            before,
            "the owner's folder is never written"
        );

        // A managed account keeps its own Keychain item: the one named after its folder.
        let env = claude_env(&store, &data, &account, false, "r3", "t3")
            .unwrap()
            .unwrap();
        assert_eq!(
            env["CLAUDE_SECURESTORAGE_CONFIG_DIR"],
            account.display().to_string()
        );
    }
}
