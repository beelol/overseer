//! A trained speech detector for "Filter out noise" (AC-222): Silero VAD, the speech detector that
//! ships with whisper.cpp, the recognizer Overseer already uses. Its model
//! (`ggml-silero-v6.2.0.bin`, 885,098 bytes, MIT, from ggml-org/whisper-vad on Hugging Face) is
//! downloaded with the speech model and checked against its SHA-256 by the daemon
//! (`daemon/src/voice/model.rs`). It tells speech from a burp, a cough or a desk's knock far better
//! than the sound checks alone; without it the speech gate falls back to those checks.

use anyhow::{bail, Result};
use std::path::Path;

/// Something that says how likely each stretch of sound is speech.
pub trait SpeechDetector: Send {
    /// The speech probability (0 to 1) of each window of `samples` (16 kHz mono), oldest first.
    /// Each call starts afresh: nothing is carried from one call to the next.
    fn probabilities(&mut self, samples: &[f32]) -> Result<Vec<f32>>;
    /// How many samples one probability covers.
    fn window(&self) -> usize;
}

/// Silero VAD through whisper.cpp (whisper-rs's `WhisperVadContext`), on the CPU: the model is
/// tiny, and the GPU would cost more to start than the work takes.
pub struct Silero {
    ctx: whisper_rs::WhisperVadContext,
}

impl Silero {
    pub fn load(path: &Path) -> Result<Self> {
        whisper_rs::install_logging_hooks();
        let Some(p) = path.to_str() else { bail!("the speech detector's path is not text") };
        let mut params = whisper_rs::WhisperVadContextParams::new();
        params.set_n_threads(1);
        params.set_use_gpu(false);
        let ctx = whisper_rs::WhisperVadContext::new(p, params)
            .map_err(|e| anyhow::anyhow!("loading the speech detector {}: {e:?}", path.display()))?;
        Ok(Self { ctx })
    }
}

impl SpeechDetector for Silero {
    fn probabilities(&mut self, samples: &[f32]) -> Result<Vec<f32>> {
        if samples.is_empty() {
            return Ok(Vec::new());
        }
        self.ctx
            .detect_speech(samples)
            .map_err(|e| anyhow::anyhow!("the speech detector failed: {e:?}"))?;
        Ok(self.ctx.probabilities().to_vec())
    }

    /// Silero VAD's window at 16 kHz: 512 samples, 32 ms.
    fn window(&self) -> usize {
        512
    }
}
