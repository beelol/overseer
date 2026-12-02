//! The voice Overseer speaks in (AC-218): the Mac's voices with their quality, the one Overseer
//! picks by itself, and a preview of a voice.
//!
//! The listener lists the voices (`overseer-listener --voices`): macOS reports each with typed
//! fields (its quality: default, Enhanced or Premium; whether it is a novelty voice or the owner's
//! Personal Voice), and the listener picks the best one in the Mac's language. A preview is said
//! by the listener too (`--preview`), made in memory and played on the default output with no
//! microphone; tests use the audio test sink instead, which records which voice said which line.

use super::{listener_path, settings};
use crate::daemon::Daemon;
use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::BufRead;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// What a preview says.
pub const PREVIEW_LINE: &str = "Hi, I'm Overseer. This is how I sound when I answer you.";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Voice {
    pub name: String,
    pub identifier: String,
    pub language: String,
    pub quality: String,
    #[serde(default)]
    pub novelty: bool,
    #[serde(default)]
    pub personal: bool,
}

#[derive(Clone, Debug, Deserialize)]
struct Listed {
    voices: Vec<Voice>,
    best: Option<String>,
    #[serde(default)]
    locale: String,
}

static CACHE: Mutex<Option<(Instant, Listed)>> = Mutex::new(None);

fn listed() -> Result<Listed> {
    if let Some((at, l)) = CACHE.lock().unwrap().as_ref() {
        if at.elapsed() < Duration::from_secs(60) {
            return Ok(l.clone());
        }
    }
    let path = listener_path().ok_or_else(|| anyhow!("the listener (overseer-listener) is not installed next to the daemon"))?;
    let out = std::process::Command::new(&path)
        .arg("--voices")
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .with_context(|| format!("listing voices with {}", path.display()))?;
    let line = String::from_utf8_lossy(&out.stdout);
    let v: Value = serde_json::from_str(line.trim()).context("the listener's list of voices")?;
    if v["type"] == "error" {
        bail!("{}", v["message"].as_str().unwrap_or("the voices could not be listed"));
    }
    let l: Listed = serde_json::from_value(v)?;
    *CACHE.lock().unwrap() = Some((Instant::now(), l.clone()));
    Ok(l)
}

/// The Mac's voices, as the listener reports them.
pub fn list() -> Result<Vec<Voice>> {
    Ok(listed()?.voices)
}

/// `voice.voices`: the voices, the one Overseer picks by itself, and the one it speaks in now.
pub fn voices(d: &Arc<Daemon>, _p: &Value) -> Result<Value> {
    let s = settings(d)?;
    let l = listed()?;
    let chosen_installed = !s.voice.is_empty() && l.voices.iter().any(|v| v.name == s.voice);
    let speaking_in = if chosen_installed { Some(s.voice.clone()) } else { l.best.clone() };
    Ok(json!({
        "voices": l.voices.iter().filter(|v| !v.novelty).collect::<Vec<_>>(),
        "best": l.best,
        "chosen": s.voice,
        "speaking_in": speaking_in,
        "locale": l.locale,
    }))
}

/// `voice.preview`: says one line in a voice (the one given, else the one Overseer speaks in). It
/// works while Voice Mode is off, opens no microphone, and waits while Overseer is speaking.
pub fn preview(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    let s = settings(d)?;
    let l = listed()?;
    let name = match p.get("voice").and_then(|v| v.as_str()).filter(|v| !v.is_empty()) {
        Some(n) => {
            if !l.voices.iter().any(|v| v.name == n) {
                bail!("the voice {n} is not installed on this Mac");
            }
            Some(n.to_string())
        }
        None if !s.voice.is_empty() && l.voices.iter().any(|v| v.name == s.voice) => Some(s.voice.clone()),
        None => l.best.clone(),
    };
    let v = super::voice();
    if v.is_some_and(|v| v.st.lock().unwrap().speaking) {
        bail!("Overseer is speaking; try the preview again when it is done");
    }
    // Tests: the audio test sink records which voice would say which line; nothing plays.
    if let Some(path) = crate::test_hooks::var_os("OVERSEER_TEST_AUDIO_LOG") {
        use sha2::Digest;
        use std::io::Write;
        let digest = format!("{:x}", sha2::Sha256::digest(PREVIEW_LINE.as_bytes()));
        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
        f.write_all(format!("voice-preview:{}:{}\n", name.as_deref().unwrap_or("system default"), &digest[..12]).as_bytes())?;
        return Ok(json!({"previewing": true, "voice": name, "line": PREVIEW_LINE}));
    }
    let path = listener_path().ok_or_else(|| anyhow!("the listener (overseer-listener) is not installed next to the daemon"))?;
    let mut cmd = std::process::Command::new(path);
    cmd.args(["--preview", PREVIEW_LINE]);
    if let Some(n) = &name {
        cmd.args(["--voice", n]);
    }
    if s.rate > 0 {
        cmd.args(["--rate", &s.rate.to_string()]);
    }
    let mut child = cmd
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()?;
    let stdout = child.stdout.take().ok_or_else(|| anyhow!("no output from the preview"))?;
    std::thread::spawn(move || {
        // The listener, when it runs, ignores its microphone while the preview plays, so the
        // preview is never heard as the owner.
        for line in std::io::BufReader::new(stdout).lines().map_while(|l| l.ok()) {
            if let Ok(e) = serde_json::from_str::<Value>(&line) {
                if e["type"] == "preview" {
                    if let Some(v) = super::voice() {
                        v.send(json!({"cmd": "suppress", "ms": e["duration_ms"].as_u64().unwrap_or(4000) + 300}));
                    }
                }
            }
        }
        let _ = child.wait();
    });
    Ok(json!({"previewing": true, "voice": name, "line": PREVIEW_LINE}))
}
