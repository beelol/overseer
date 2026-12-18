//! The speech model (AC-162, AC-173): whisper.cpp's English models, downloaded only when the owner
//! asks (`voice.download`, after the size is shown), checked against a pinned SHA-256, and kept
//! under the daemon's data folder. Loaded only by the listener, inside the memory budget.
//!
//! With it comes whisper.cpp's speech detector, Silero VAD (AC-222): `ggml-silero-v6.2.0.bin`,
//! 885,098 bytes, MIT, from ggml-org/whisper-vad on Hugging Face, pinned the same way and
//! downloaded with the speech model. "Filter out noise" uses it to tell speech from a burp, a cough
//! or a desk's knock; until it is downloaded the listener's sound checks decide alone.

use super::Voice;
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use sha2::Digest;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::Arc;

/// The models Voice Mode can use: name, size in bytes, SHA-256.
const MODELS: &[(&str, u64, &str)] = &[
    (
        "small.en",
        487_614_201,
        "c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d",
    ),
    (
        "base.en",
        147_964_211,
        "a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002",
    ),
];
pub const NAMES: &[&str] = &["small.en", "base.en"];

/// The speech detector (Silero VAD for whisper.cpp): name, size in bytes, SHA-256 (the file's
/// Git LFS id on Hugging Face) and where it comes from.
pub const DETECTOR: (&str, u64, &str) = (
    "silero-v6.2.0",
    885_098,
    "2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987",
);
const DETECTOR_URL: &str = "https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v6.2.0.bin";

pub fn path(name: &str) -> PathBuf {
    if let Some(p) = std::env::var_os("OVERSEER_VOICE_MODEL") {
        return PathBuf::from(p);
    }
    folder().join(format!("ggml-{name}.bin"))
}

fn folder() -> PathBuf {
    crate::paths::data_dir().join("voice").join("models")
}

/// Where the speech detector is kept: beside the speech models.
pub fn detector_path() -> PathBuf {
    if let Some(p) = std::env::var_os("OVERSEER_VOICE_DETECTOR") {
        return PathBuf::from(p);
    }
    folder().join(format!("ggml-{}.bin", DETECTOR.0))
}

/// One file Voice Mode downloads: the speech model or the speech detector.
#[derive(Clone, Debug)]
pub struct File {
    pub name: String,
    /// `speech` (the speech model) or `detector` (the speech detector).
    pub kind: &'static str,
    pub bytes: u64,
    pub sha: &'static str,
    pub url: String,
    pub target: PathBuf,
}

/// The files Voice Mode needs with the speech model `name`, there or not: the model, then the
/// speech detector.
pub fn files(name: &str) -> Vec<File> {
    files_in(name, path(name), detector_path())
}

/// What `voice.download` still has to fetch; empty once both files are there.
pub fn missing(name: &str) -> Vec<File> {
    files(name).into_iter().filter(|f| !f.target.exists()).collect()
}

fn files_in(name: &str, model: PathBuf, detector: PathBuf) -> Vec<File> {
    let mut out = Vec::new();
    if let Some(&(n, bytes, sha)) = MODELS.iter().find(|m| m.0 == name) {
        let url = std::env::var("OVERSEER_VOICE_MODEL_URL").unwrap_or_else(|_| {
            format!("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-{n}.bin")
        });
        out.push(File { name: n.to_string(), kind: "speech", bytes, sha, url, target: model });
    }
    let url = std::env::var("OVERSEER_VOICE_DETECTOR_URL").unwrap_or_else(|_| DETECTOR_URL.to_string());
    out.push(File { name: DETECTOR.0.to_string(), kind: "detector", bytes: DETECTOR.1, sha: DETECTOR.2, url, target: detector });
    out
}

/// The files for `voice.get`: name, kind, size and whether each is there.
pub fn describe(name: &str) -> Value {
    Value::Array(
        files(name)
            .iter()
            .map(|f| json!({"name": f.name, "kind": f.kind, "bytes": f.bytes, "downloaded": f.target.exists()}))
            .collect(),
    )
}

pub fn size(name: &str) -> u64 {
    MODELS
        .iter()
        .find(|m| m.0 == name)
        .map(|m| m.1)
        .unwrap_or(0)
}

/// Memory a model takes once loaded: whisper.cpp's own figures (base 388 MB, small 852 MB).
pub fn memory_needed(name: &str) -> u64 {
    match name {
        "base.en" => 388_000_000,
        "small.en" => 852_000_000,
        other => size(other).max(500_000_000) * 2,
    }
}

/// A speech model is loaded only inside Gate L's memory budget (AC-140, AC-173), checked before
/// the listener starts. `OVERSEER_TEST_MEMORY` sets the machine's memory in tests.
pub fn check_budget(name: &str) -> Result<()> {
    let mem = crate::sys::memory()?;
    let budget = crate::local::budget(&mem, &crate::continuity::settings().pick_options(false), 0);
    let need = memory_needed(name);
    if need > budget.budget {
        bail!(
            "the speech model {name} needs {} MB and the memory budget is {} MB now; Voice Mode waits for memory",
            need / 1_000_000,
            budget.budget / 1_000_000
        );
    }
    Ok(())
}

/// Starts the download in the background, of the speech model and the speech detector that are
/// not there yet, one after the other; progress (over both) goes on the live channel.
pub fn download(v: &Arc<Voice>, name: &str) -> Result<Value> {
    if !MODELS.iter().any(|m| m.0 == name) {
        bail!("unknown model {name}");
    }
    let files = missing(name);
    let bytes: u64 = files.iter().map(|f| f.bytes).sum();
    if files.is_empty() {
        return Ok(json!({"downloaded": true, "bytes": 0}));
    }
    if v.st
        .lock()
        .unwrap()
        .download
        .as_ref()
        .is_some_and(|d| d["state"] == "downloading")
    {
        return Ok(json!({"downloading": true}));
    }
    v.st.lock().unwrap().download =
        Some(json!({"state": "downloading", "received": 0, "bytes": bytes}));
    let v = v.clone();
    let name = name.to_string();
    std::thread::spawn(move || {
        let mut before = 0u64;
        let mut result = Ok(());
        for f in &files {
            result = fetch(&v, &f.url, &f.target, f.bytes, f.sha, before, bytes);
            if result.is_err() {
                break;
            }
            before += f.bytes;
        }
        let state = match &result {
            Ok(()) => json!({"state": "done", "bytes": bytes}),
            Err(e) => json!({"state": "failed", "reason": e.to_string()}),
        };
        v.st.lock().unwrap().download = Some(state.clone());
        v.emit(json!({"kind": "download", "model": name, "progress": state}));
    });
    Ok(json!({"downloading": true, "bytes": bytes}))
}

/// One file: `before` bytes of the download came before it, `total` in all (for the progress).
fn fetch(v: &Arc<Voice>, url: &str, target: &PathBuf, bytes: u64, sha: &str, before: u64, total: u64) -> Result<()> {
    let dir = target
        .parent()
        .ok_or_else(|| anyhow!("no folder for the model"))?;
    crate::paths::ensure_private_dir(dir)?;
    let resp = ureq::get(url).call()?;
    let mut reader = resp.into_reader();
    // A download that fails or does not match is never kept.
    crate::paths::write_atomic(target, 0o644, true, |file| {
        let mut hash = sha2::Sha256::new();
        let mut received = 0u64;
        let mut buf = vec![0u8; 1 << 16];
        let mut last = std::time::Instant::now();
        loop {
            let n = reader.read(&mut buf)?;
            if n == 0 {
                break;
            }
            file.write_all(&buf[..n])?;
            hash.update(&buf[..n]);
            received += n as u64;
            if received > bytes {
                bail!("the download is larger than the model");
            }
            if last.elapsed().as_millis() >= 500 {
                last = std::time::Instant::now();
                let p = json!({"state": "downloading", "received": before + received, "bytes": total});
                v.st.lock().unwrap().download = Some(p.clone());
                v.emit(json!({"kind": "download", "progress": p}));
            }
        }
        let got = hash
            .finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        if received != bytes || got != sha {
            bail!("the model did not match its checksum and was deleted");
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    /// AC-222: the speech detector is pinned like the speech models: its official file, size and
    /// SHA-256, kept beside them, and fetched by the same download when it is not there.
    #[test]
    fn the_speech_detector_is_pinned_and_downloaded_with_the_model() {
        assert_eq!(super::DETECTOR, ("silero-v6.2.0", 885_098, "2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987"));
        assert_eq!(super::DETECTOR_URL, "https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v6.2.0.bin");
        let dir = tempfile::tempdir().unwrap();
        let (model, detector) = (dir.path().join("ggml-small.en.bin"), dir.path().join("ggml-silero-v6.2.0.bin"));
        let missing = || -> Vec<(String, &'static str)> {
            super::files_in("small.en", model.clone(), detector.clone())
                .into_iter()
                .filter(|f| !f.target.exists())
                .map(|f| (f.name, f.kind))
                .collect()
        };
        assert_eq!(missing(), [("small.en".to_string(), "speech"), ("silero-v6.2.0".to_string(), "detector")]);
        std::fs::write(&model, b"x").unwrap();
        assert_eq!(missing(), [("silero-v6.2.0".to_string(), "detector")], "the owner who has the speech model gets the detector alone");
        std::fs::write(&detector, b"x").unwrap();
        assert!(missing().is_empty());
        let both = super::files_in("small.en", model.clone(), detector.clone());
        assert_eq!((both[1].bytes, both[1].sha, both[1].target.parent()), (885_098, super::DETECTOR.2, model.parent()), "kept beside the speech model");
    }
}
