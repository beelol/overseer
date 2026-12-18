//! The speech gate (AC-164): decides from the sound alone whether someone is speaking.
//!
//! The owner's complaint about other voice modes is that they stop what they are doing at a tiny
//! noise when nobody is talking. So the gate opens only for sound with the shape of speech:
//! voiced (periodic at a speaking pitch), in the speech band, well above the room's noise floor,
//! for long enough, and with a pitch that moves the way speech does. Taps, clicks, typing, a door,
//! a cough, a breathy laugh, a fan and sustained musical notes do not open it.
//!
//! The gate also gives the level that moves the mark (AC-177): one number, 0 to 1, and only while
//! the gate is open.
//!
//! "Filter out noise" (AC-222, on by default) is the owner's choice. On, the gate also asks that
//! the voice be modal, the way speech is: clean periodicity, a pitch that moves smoothly from one
//! frame to the next and in a speaking range, held for at least 100 ms without a break. A burp, a
//! throat clear and the voiced tail of a cough are rough voice (their period wanders from cycle to
//! cycle), and a desk's knocks ring in short bursts; none of them opens it (the owner's first
//! check, had a burp become "Go!" and coughs move the mark). With the trained speech
//! detector's model downloaded (`crate::vad`, Silero VAD), the filter also asks it whether the latest
//! sound is speech. Off, any sound well above the room's floor opens the gate and moves the mark.

use crate::pcm::{FRAME, RATE};

/// The gate's numbers. The spike (AC-162) sets them on the owner's Mac; a change is recorded in
/// docs/rfcs/voice-mode.md.
#[derive(Clone, Debug)]
pub struct GateConfig {
    /// A frame counts as voiced when it is at least this far above the noise floor (dB)...
    pub above_floor_db: f32,
    /// ...and at least this loud in absolute terms (dB relative to full scale).
    pub min_level_db: f32,
    /// Normalized autocorrelation needed for a frame to count as periodic.
    pub voicing: f32,
    /// Share of the frame's energy that must be in the speech band: a voice carries most of its
    /// energy above 200 Hz, a door's thud or a hum below it.
    pub band_share: f32,
    /// The window looked at to open the gate, in frames (20 ms each).
    pub window: usize,
    /// Voiced frames needed in that window: 9 of 16 is 180 ms of voice in 320 ms.
    pub voiced_needed: usize,
    /// Two voiced frames whose periodicity has this similar a shape sound the same.
    pub same_shape: f32,
    /// Above this share of same-sounding steps in the window, the sound is a ring, a chime or a
    /// held note, not speech: speech changes its shape all the time.
    pub steady_share: f32,
    /// The fast way in, for a strong and changing voice: this many voiced frames of the last
    /// `fast_window` (7 of 8 is 140 ms in 160 ms), each at least `fast_above_db` over the floor.
    pub fast_needed: usize,
    pub fast_window: usize,
    pub fast_above_db: f32,
    /// Frames without voice before the gate closes again (300 ms).
    pub hangover: usize,
    /// How fast the noise floor may rise, in dB per second (it falls at once).
    pub floor_rise_db_per_s: f32,
    /// "Filter out noise" (AC-222): only speech-shaped voice opens the gate. Off, any sound does.
    pub filter: bool,
    /// With the filter on: the voiced frames' median periodicity must be at least this...
    pub clean_voicing: f32,
    /// ...at least this share of the steps between neighbouring voiced frames must be smooth...
    pub smooth_share: f32,
    /// ...a smooth step moving the pitch by this share at most (octave errors folded in)...
    pub smooth_step: f32,
    /// ...the median pitch must be at least this (Hz)...
    pub min_pitch_hz: f32,
    /// ...the voice must hold for this many frames in a row...
    pub min_run: usize,
    /// ...it must not ring: a knock starts at its loudest and only dies away, where a syllable
    /// rises into its vowel...
    pub ring_check: bool,
    /// ...it must cross zero at least this often per pitch period (the voiced frames' median): a
    /// struck desk rings in one mode, about twice a period; a voice's formants make it more...
    pub min_crossings: f32,
    /// ...and no unvoiced burst this many dB louder than the voice may lead it (a cough's
    /// explosion before its voiced tail; 0 is off).
    pub burst_db: f32,
    /// With the trained speech detector (`crate::vad`, when its model is downloaded): of the last
    /// `vad_recent` windows it scores (32 ms each), at least `vad_needed` must reach `vad_threshold`.
    pub vad_threshold: f32,
    pub vad_recent: usize,
    pub vad_needed: usize,
    /// How much of the latest sound the detector scores at a time, in ms.
    pub vad_ms: usize,
    /// Whether the sound checks above still apply when the detector decides.
    pub shape_with_vad: bool,
    /// With the filter off: this many of the last `loud_window` frames well above the floor open it
    /// (one of one: the mark follows every sound, a single tap included).
    pub loud_needed: usize,
    pub loud_window: usize,
}

impl Default for GateConfig {
    fn default() -> Self {
        Self {
            above_floor_db: 12.0,
            min_level_db: -60.0,
            voicing: 0.45,
            band_share: 0.3,
            window: 16,
            voiced_needed: 9,
            same_shape: 0.97,
            steady_share: 0.6,
            fast_needed: 7,
            fast_window: 8,
            fast_above_db: 18.0,
            hangover: 15,
            floor_rise_db_per_s: 1.5,
            filter: true,
            clean_voicing: 0.6,
            smooth_share: 0.6,
            smooth_step: 0.12,
            min_pitch_hz: 75.0,
            min_run: 3,
            // Measured and left off: speech whose first syllable starts loud and dies away looked
            // like a ring and opened 100 ms later, for 7 of the 400 body noises kept out.
            ring_check: false,
            min_crossings: 0.0,
            burst_db: 6.0,
            loud_needed: 1,
            loud_window: 1,
            vad_threshold: 0.85,
            vad_recent: 6,
            vad_needed: 1,
            vad_ms: 640,
            shape_with_vad: true,
        }
    }
}

impl GateConfig {
    /// The default numbers with "Filter out noise" on or off.
    pub fn with_filter(filter: bool) -> Self {
        Self {
            filter,
            ..Self::default()
        }
    }
}

/// A second-order section (RBJ cookbook), for the speech band.
#[derive(Clone, Debug)]
struct Biquad {
    b: [f32; 3],
    a: [f32; 2],
    z: [f32; 2],
}

impl Biquad {
    fn new(kind: &str, hz: f32) -> Self {
        let w = 2.0 * std::f32::consts::PI * hz / RATE as f32;
        let (s, c) = w.sin_cos();
        let alpha = s / (2.0 * std::f32::consts::FRAC_1_SQRT_2);
        let (b, a0, a) = match kind {
            "high" => (
                [(1.0 + c) / 2.0, -(1.0 + c), (1.0 + c) / 2.0],
                1.0 + alpha,
                [-2.0 * c, 1.0 - alpha],
            ),
            _ => (
                [(1.0 - c) / 2.0, 1.0 - c, (1.0 - c) / 2.0],
                1.0 + alpha,
                [-2.0 * c, 1.0 - alpha],
            ),
        };
        Self {
            b: [b[0] / a0, b[1] / a0, b[2] / a0],
            a: [a[0] / a0, a[1] / a0],
            z: [0.0; 2],
        }
    }

    fn run(&mut self, x: f32) -> f32 {
        let y = self.b[0] * x + self.z[0];
        self.z[0] = self.b[1] * x - self.a[0] * y + self.z[1];
        self.z[1] = self.b[2] * x - self.a[1] * y;
        y
    }
}

/// What one 20 ms frame looked like.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Frame {
    /// Loudness in the speech band, dB relative to full scale.
    pub level_db: f32,
    /// The noise floor after this frame.
    pub floor_db: f32,
    /// Periodicity, 0 to 1.
    pub voicing: f32,
    /// The pitch period in samples, when periodic.
    pub period: Option<usize>,
    pub voiced: bool,
    /// Voiced, and sounding the same as the voiced frame before it.
    pub steady: bool,
    /// Well above the floor and in the speech band, voiced or not: any sound that counts with the
    /// filter off.
    pub loud: bool,
    /// Zero crossings of the frame in the speech band.
    pub crossings: u16,
}

/// A change the gate reports.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum GateEvent {
    /// Speech started. `lead` is how many samples before this frame it began (the window's
    /// first voiced frame), so the utterance can include its first syllable.
    Open { lead: usize },
    /// Speech stopped (after the hangover).
    Close,
}

pub struct SpeechGate {
    cfg: GateConfig,
    hp: Biquad,
    lp: Biquad,
    /// Removes only the DC offset, for the frame's whole energy.
    dc: Biquad,
    /// The last two frames after the band-pass, for a 40 ms voicing window.
    band: Vec<f32>,
    floor_db: f32,
    frames_seen: u64,
    recent: std::collections::VecDeque<Frame>,
    /// The last voiced frame's periodicity shape.
    last_shape: Option<Vec<f32>>,
    open: bool,
    quiet: usize,
    level: f32,
    /// The voice's recent peak, so the mark follows syllables whatever the microphone's gain.
    peak_db: f32,
    /// The trained speech detector, when its model is downloaded (AC-222).
    detector: Option<Box<dyn crate::vad::SpeechDetector>>,
    /// The latest sound as it came, for the detector: `vad_ms` at most, in memory only (AC-173).
    raw: std::collections::VecDeque<f32>,
    /// The detector failed once: the sound checks decide from then on.
    detector_failed: bool,
}

impl SpeechGate {
    pub fn new(cfg: GateConfig) -> Self {
        Self {
            cfg,
            hp: Biquad::new("high", 200.0),
            lp: Biquad::new("low", 3800.0),
            dc: Biquad::new("high", 20.0),
            band: vec![0.0; 2 * FRAME],
            floor_db: -70.0,
            frames_seen: 0,
            recent: Default::default(),
            last_shape: None,
            open: false,
            quiet: 0,
            level: 0.0,
            peak_db: -100.0,
            detector: None,
            raw: Default::default(),
            detector_failed: false,
        }
    }

    /// Gives the gate the trained speech detector: with "Filter out noise" on, it decides whether
    /// voice is speech (AC-222).
    pub fn set_detector(&mut self, detector: Option<Box<dyn crate::vad::SpeechDetector>>) {
        self.detector = detector;
        self.detector_failed = false;
    }

    pub fn has_detector(&self) -> bool {
        self.detector.is_some() && !self.detector_failed
    }

    pub fn is_open(&self) -> bool {
        self.open
    }

    /// "Filter out noise" on or off (AC-222), from the next frame.
    pub fn set_filter(&mut self, on: bool) {
        self.cfg.filter = on;
    }

    pub fn filter(&self) -> bool {
        self.cfg.filter
    }

    /// The level for the mark: 0 to 1 while the gate is open, 0 while it is closed.
    pub fn level(&self) -> f32 {
        if self.open {
            self.level
        } else {
            0.0
        }
    }

    pub fn floor_db(&self) -> f32 {
        self.floor_db
    }

    /// Feeds one frame of `FRAME` samples; returns the frame's analysis and any change.
    pub fn push(&mut self, samples: &[f32]) -> (Frame, Option<GateEvent>) {
        debug_assert_eq!(samples.len(), FRAME);
        if self.has_detector() {
            self.raw.extend(samples.iter().copied());
            let keep = self.cfg.vad_ms * RATE as usize / 1000;
            while self.raw.len() > keep {
                self.raw.pop_front();
            }
        }
        self.band.drain(..FRAME);
        let mut whole = 0.0f32;
        for &x in samples {
            let y = self.lp.run(self.hp.run(x));
            self.band.push(y);
            let w = self.dc.run(x);
            whole += w * w;
        }
        let cur = &self.band[FRAME..];
        let energy = cur.iter().map(|v| v * v).sum::<f32>() / FRAME as f32;
        let crossings = cur.windows(2).filter(|w| (w[0] >= 0.0) != (w[1] >= 0.0)).count() as u16;
        let in_band = energy * FRAME as f32 / whole.max(1e-12);
        let level_db = 10.0 * (energy + 1e-12).log10() + 3.01; // a full-scale sine reads 0 dB
                                                               // The floor falls at once and rises slowly, so a steady fan or hum becomes the floor while
                                                               // speech, which comes and goes, stays above it. It starts from the first frames heard.
        self.frames_seen += 1;
        if self.frames_seen <= 5 || level_db < self.floor_db {
            self.floor_db = if self.frames_seen == 1 {
                level_db
            } else {
                self.floor_db.min(level_db).max(-100.0)
            };
        } else {
            self.floor_db += self.cfg.floor_rise_db_per_s / 50.0;
            self.floor_db = self.floor_db.min(level_db);
        }
        // Periodicity is only worth measuring for a frame loud enough to count.
        let loud = level_db >= self.cfg.min_level_db
            && level_db - self.floor_db >= self.cfg.above_floor_db
            && in_band >= self.cfg.band_share;
        let (voicing, period, shape) = if loud {
            periodicity(&self.band)
        } else {
            (0.0, None, Vec::new())
        };
        let voiced = loud && voicing >= self.cfg.voicing;
        let steady = voiced
            && self
                .last_shape
                .as_ref()
                .is_some_and(|prev| similarity(prev, &shape) >= self.cfg.same_shape);
        if voiced {
            self.last_shape = Some(shape);
        } else {
            self.last_shape = None;
        }
        let frame = Frame {
            level_db,
            floor_db: self.floor_db,
            voicing,
            period: if voiced { period } else { None },
            voiced,
            steady,
            loud,
            crossings,
        };
        // With the filter off any loud frame counts as the voice (AC-222).
        let active = if self.cfg.filter { voiced } else { loud };
        self.recent.push_back(frame);
        if self.recent.len() > self.cfg.window {
            self.recent.pop_front();
        }
        // The mark's level follows the syllables: a voiced frame at the voice's recent peak is 1,
        // 30 dB under it is 0, on a curve that leaves room between syllables. The peak jumps up at
        // once and falls back 6 dB a second.
        if active {
            self.peak_db = self.peak_db.max(level_db);
        } else {
            self.peak_db = (self.peak_db - 6.0 / 50.0).max(self.floor_db + self.cfg.above_floor_db);
        }
        let target = ((level_db - (self.peak_db - 30.0)) / 30.0)
            .clamp(0.0, 1.0)
            .powf(2.2);
        self.level = if active {
            target
        } else {
            self.level.min(target)
        };
        let mut event = None;
        if !self.open {
            let window: Vec<Frame> = self.recent.iter().copied().collect();
            let opens_now = if self.cfg.filter && self.has_detector() {
                base(&window, &self.cfg)
                    && (!self.cfg.shape_with_vad || modal_voice(&window, &self.cfg))
                    && self.detector_says_speech(&window)
            } else {
                opens(&window, &self.cfg)
            };
            if opens_now {
                self.open = true;
                self.quiet = 0;
                let first = self
                    .recent
                    .iter()
                    .position(|f| if self.cfg.filter { f.voiced } else { f.loud })
                    .unwrap_or(0);
                event = Some(GateEvent::Open {
                    lead: (self.cfg.window - first) * FRAME,
                });
            }
        } else if active {
            self.quiet = 0;
        } else {
            self.quiet += 1;
            if self.quiet >= self.cfg.hangover {
                self.open = false;
                self.level = 0.0;
                self.peak_db = -100.0;
                event = Some(GateEvent::Close);
            }
        }
        (frame, event)
    }

    /// Whether the detector scores the latest sound as speech. If it fails, the sound checks decide
    /// from then on (and for this frame).
    fn detector_says_speech(&mut self, window: &[Frame]) -> bool {
        let audio: Vec<f32> = self.raw.iter().copied().collect();
        let Some(d) = self.detector.as_mut() else { return modal_voice(window, &self.cfg) };
        match d.probabilities(&audio) {
            Ok(p) => speech_scored(&p, &self.cfg),
            Err(_) => {
                self.detector_failed = true;
                modal_voice(window, &self.cfg)
            }
        }
    }

    /// The gate's numbers.
    pub fn config(&self) -> &GateConfig {
        &self.cfg
    }
}

/// Normalized autocorrelation over a speaking pitch range (60 to 400 Hz): the strongest value, its
/// period in 16 kHz samples, and the whole curve (the frame's "shape"). It runs on every other
/// sample: the band ends at 3.8 kHz, under 8 kHz's limit.
fn periodicity(x: &[f32]) -> (f32, Option<usize>, Vec<f32>) {
    let d: Vec<f32> = x.iter().step_by(2).copied().collect();
    let n = d.len();
    let half = RATE / 2;
    let (min_lag, max_lag) = ((half / 400) as usize, ((half / 60) as usize).min(n / 2));
    let mut best = (0.0f32, None);
    let mut shape = Vec::with_capacity(max_lag + 1);
    for lag in 1..=max_lag {
        let (mut r, mut e0, mut e1) = (0.0f32, 0.0f32, 0.0f32);
        for i in 0..n - lag {
            r += d[i] * d[i + lag];
            e0 += d[i] * d[i];
            e1 += d[i + lag] * d[i + lag];
        }
        let c = r / (e0 * e1).sqrt().max(1e-12);
        shape.push(c);
        if lag >= min_lag && c > best.0 {
            best = (c, Some(lag * 2));
        }
    }
    (best.0, best.1, shape)
}

/// Whether the gate opens on this window of frames (the last `window` frames, oldest first).
pub fn opens(recent: &[Frame], cfg: &GateConfig) -> bool {
    if !cfg.filter {
        return recent.iter().rev().take(cfg.loud_window).filter(|f| f.loud).count() >= cfg.loud_needed;
    }
    base(recent, cfg) && modal_voice(recent, cfg)
}

/// Enough voice, recently enough, that is not a held note: what every opening needs.
pub fn base(recent: &[Frame], cfg: &GateConfig) -> bool {
    let voiced_n = recent.iter().filter(|f| f.voiced).count();
    let fast = recent
        .iter()
        .rev()
        .take(cfg.fast_window)
        .filter(|f| f.voiced && f.level_db - f.floor_db >= cfg.fast_above_db)
        .count();
    let enough = (recent.len() == cfg.window && voiced_n >= cfg.voiced_needed) || fast >= cfg.fast_needed;
    enough && !held_note(recent, cfg)
}

/// Whether the detector's scores (oldest first) read as speech: of the last `vad_recent`
/// windows, at least `vad_needed` reach `vad_threshold`.
pub fn speech_scored(probabilities: &[f32], cfg: &GateConfig) -> bool {
    let recent = &probabilities[probabilities.len().saturating_sub(cfg.vad_recent)..];
    recent.iter().filter(|p| **p >= cfg.vad_threshold).count() >= cfg.vad_needed
}

/// A ring, a chime or a held note sounds the same from frame to frame; speech never does.
fn held_note(recent: &[Frame], cfg: &GateConfig) -> bool {
    let voiced = recent.iter().filter(|f| f.voiced).count();
    let steady = recent.iter().filter(|f| f.steady).count();
    voiced >= 3 && steady as f32 / (voiced - 1) as f32 > cfg.steady_share
}

/// What "Filter out noise" looks at in the frames that would open the gate (AC-222).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct VoiceShape {
    /// The voiced frames' median periodicity, 0 to 1.
    pub voicing: f32,
    /// The share of steps between neighbouring voiced frames that move the pitch smoothly.
    pub smooth: f32,
    /// The voiced frames' median pitch, Hz.
    pub pitch_hz: f32,
    /// The longest stretch of voiced frames in a row.
    pub run: usize,
    /// Every stretch of two or more voiced frames starts at its loudest and only dies away.
    pub rings: bool,
    /// The voiced frames' median zero crossings per pitch period.
    pub crossings: f32,
    /// How much louder than the voice's peak the loudest unvoiced frame just before it is, dB
    /// (very negative when there is none).
    pub burst_db: f32,
}

/// The shape of the voice in `frames`.
pub fn voice_shape(frames: &[Frame], cfg: &GateConfig) -> VoiceShape {
    let mut voicing: Vec<f32> = frames.iter().filter(|f| f.voiced).map(|f| f.voicing).collect();
    voicing.sort_by(|a, b| a.total_cmp(b));
    let mut pitch: Vec<f32> = frames
        .iter()
        .filter_map(|f| f.period)
        .map(|p| RATE as f32 / p as f32)
        .collect();
    pitch.sort_by(|a, b| a.total_cmp(b));
    let (mut steps, mut smooth) = (0usize, 0usize);
    for w in frames.windows(2) {
        if let (Some(a), Some(b)) = (w[0].period, w[1].period) {
            steps += 1;
            if pitch_step(a, b) <= cfg.smooth_step {
                smooth += 1;
            }
        }
    }
    // The stretches of voiced frames: (first, last).
    let mut runs: Vec<(usize, usize)> = Vec::new();
    for (i, f) in frames.iter().enumerate() {
        if f.voiced {
            match runs.last_mut() {
                Some(r) if r.1 + 1 == i => r.1 = i,
                _ => runs.push((i, i)),
            }
        }
    }
    let longest = runs.iter().map(|r| r.1 - r.0 + 1).max().unwrap_or(0);
    let long: Vec<&(usize, usize)> = runs.iter().filter(|r| r.1 > r.0).collect();
    let rings = !long.is_empty()
        && long.iter().all(|&&(a, b)| {
            let run = &frames[a..=b];
            let top = run.iter().map(|f| f.level_db).fold(f32::MIN, f32::max);
            run[0].level_db >= top - 0.01 && run.windows(2).all(|w| w[1].level_db <= w[0].level_db + 1.0)
        });
    let mut cpp: Vec<f32> = frames
        .iter()
        .filter_map(|f| f.period.map(|p| f.crossings as f32 * p as f32 / FRAME as f32))
        .collect();
    cpp.sort_by(|a, b| a.total_cmp(b));
    let burst_db = runs
        .iter()
        .max_by_key(|r| r.1 - r.0)
        .map(|&(a, b)| {
            let peak = frames[a..=b].iter().map(|f| f.level_db).fold(f32::MIN, f32::max);
            let lead = frames[a.saturating_sub(3)..a].iter().filter(|f| !f.voiced).map(|f| f.level_db).fold(f32::MIN, f32::max);
            if lead == f32::MIN { -100.0 } else { lead - peak }
        })
        .unwrap_or(-100.0);
    VoiceShape {
        voicing: voicing.get(voicing.len() / 2).copied().unwrap_or(0.0),
        smooth: if steps == 0 { 0.0 } else { smooth as f32 / steps as f32 },
        pitch_hz: pitch.get(pitch.len() / 2).copied().unwrap_or(0.0),
        run: longest,
        rings,
        crossings: cpp.get(cpp.len() / 2).copied().unwrap_or(0.0),
        burst_db,
    }
}

/// Whether the voice in `frames` is modal voice, the way speech is (AC-222).
pub fn modal_voice(frames: &[Frame], cfg: &GateConfig) -> bool {
    let v = voice_shape(frames, cfg);
    v.voicing >= cfg.clean_voicing
        && v.smooth >= cfg.smooth_share
        && v.pitch_hz >= cfg.min_pitch_hz
        && v.run >= cfg.min_run
        && !(cfg.ring_check && v.rings)
        && v.crossings >= cfg.min_crossings
        && !(cfg.burst_db > 0.0 && v.burst_db >= cfg.burst_db)
}

/// How far the pitch moved from one voiced frame to the next, as a share of the first period, with
/// the period estimate's octave errors folded in (a doubled or halved period is the same pitch).
pub fn pitch_step(a: usize, b: usize) -> f32 {
    let (a, b) = (a as f32, b as f32);
    [b, b * 2.0, b / 2.0]
        .iter()
        .map(|x| (x - a).abs() / a.max(1.0))
        .fold(f32::MAX, f32::min)
}

/// Cosine similarity of two periodicity curves.
fn similarity(a: &[f32], b: &[f32]) -> f32 {
    let (mut ab, mut aa, mut bb) = (0.0f32, 0.0f32, 0.0f32);
    for (x, y) in a.iter().zip(b) {
        ab += x * y;
        aa += x * x;
        bb += y * y;
    }
    ab / (aa * bb).sqrt().max(1e-12)
}

#[cfg(test)]
mod tests {
    use super::*;

    pub use crate::synth::*;

    /// A stand-in for the trained detector: every window scores the same.
    struct Scores(f32);
    impl crate::vad::SpeechDetector for Scores {
        fn probabilities(&mut self, samples: &[f32]) -> anyhow::Result<Vec<f32>> {
            Ok(vec![self.0; samples.len().div_ceil(512)])
        }
        fn window(&self) -> usize {
            512
        }
    }
    struct Broken;
    impl crate::vad::SpeechDetector for Broken {
        fn probabilities(&mut self, _: &[f32]) -> anyhow::Result<Vec<f32>> {
            anyhow::bail!("broken")
        }
        fn window(&self) -> usize {
            512
        }
    }

    fn voice() -> Vec<f32> {
        let mut s = room(0.5, 0.002, 3);
        s.extend(speechlike(1.5, 0.4));
        s.extend(room(0.8, 0.002, 4));
        s
    }

    /// AC-222: with "Filter out noise" on, the trained detector decides: voice it scores as speech
    /// opens the gate, voice it does not stays out; with the filter off it is not asked; when it
    /// fails, the sound checks decide.
    #[test]
    fn the_detector_decides_with_the_filter_on() {
        let mut g = SpeechGate::new(GateConfig::default());
        g.set_detector(Some(Box::new(Scores(0.9))));
        assert_eq!(run(&mut g, &voice()).0, 1, "scored as speech");
        let mut g = SpeechGate::new(GateConfig::default());
        g.set_detector(Some(Box::new(Scores(0.1))));
        let (opens, _, level) = run(&mut g, &voice());
        assert_eq!((opens, level), (0, 0.0), "scored as not speech: no opening, no level for the mark");
        let mut g = SpeechGate::new(GateConfig::with_filter(false));
        g.set_detector(Some(Box::new(Scores(0.0))));
        assert_eq!(run(&mut g, &voice()).0, 1, "the filter off: every sound, whatever the detector says");
        let mut g = SpeechGate::new(GateConfig::default());
        g.set_detector(Some(Box::new(Broken)));
        assert_eq!(run(&mut g, &voice()).0, 1, "a failing detector: the sound checks decide");
        assert!(!g.has_detector());
    }

    #[test]
    fn the_scores_read_as_speech_by_the_last_windows() {
        let cfg = GateConfig { vad_threshold: 0.5, vad_recent: 4, vad_needed: 2, ..GateConfig::default() };
        assert!(speech_scored(&[0.0, 0.0, 0.9, 0.2, 0.6, 0.1], &cfg));
        assert!(!speech_scored(&[0.9, 0.9, 0.9, 0.2, 0.1, 0.1], &cfg), "old windows do not count");
        assert!(!speech_scored(&[], &cfg));
    }

    #[test]
    fn silence_and_room_tone_never_open() {
        for amp in [0.0, 0.001, 0.01, 0.05] {
            let mut g = SpeechGate::new(GateConfig::default());
            let (opens, _, level) = run(&mut g, &room(5.0, amp, 7));
            assert_eq!(opens, 0, "room tone at {amp}");
            assert_eq!(level, 0.0);
        }
    }

    #[test]
    fn speech_opens_within_300_ms_and_moves_the_level() {
        let mut s = room(1.0, 0.002, 3);
        s.extend(speechlike(2.0, 0.3));
        s.extend(room(1.0, 0.002, 4));
        let mut g = SpeechGate::new(GateConfig::default());
        let (opens, first, level) = run(&mut g, &s);
        assert_eq!(opens, 1);
        let open_ms = first.unwrap() as f32 * 20.0 - 1000.0;
        assert!(
            open_ms <= 300.0,
            "opened {open_ms} ms after the speech began"
        );
        assert!(level > 0.3, "level {level}");
        assert!(!g.is_open(), "closes after the speech ends");
    }

    #[test]
    fn typing_taps_and_clicks_never_open() {
        for (per_s, amp) in [(8.0, 0.3), (2.0, 0.8), (15.0, 0.1)] {
            let mut g = SpeechGate::new(GateConfig::default());
            let (opens, _, level) = run(&mut g, &clicks(6.0, per_s, amp, 11));
            assert_eq!(opens, 0, "{per_s} clicks a second at {amp}");
            assert_eq!(level, 0.0);
        }
    }

    fn over_fan(voice_amp: f32) -> usize {
        // A loud, steady fan (RMS about 0.046): alone it never opens the gate and becomes the floor.
        let mut g = SpeechGate::new(GateConfig::default());
        assert_eq!(run(&mut g, &room(4.0, 0.08, 5)).0, 0, "the fan alone");
        let voice = speechlike(1.5, voice_amp);
        let mut s = room(1.5, 0.08, 6);
        mix(&mut s, &voice, 0);
        run(&mut g, &s).0
    }

    #[test]
    fn a_steady_fan_becomes_the_floor_and_speech_over_it_opens() {
        assert_eq!(over_fan(1.1), 1, "speech about 15 dB over the fan");
    }

    #[test]
    fn faint_speech_over_a_fan_does_not_open() {
        // Talk from across the room or a video playing quietly: about 3 dB over the fan.
        assert_eq!(over_fan(0.4), 0);
    }

    #[test]
    fn a_held_note_is_not_speech() {
        // Music: chords of steady harmonic notes, changing every 400 ms.
        let notes = [220.0f32, 261.6, 329.6, 392.0, 293.7, 246.9];
        let mut s = Vec::new();
        for (k, f) in notes.iter().cycle().take(15).enumerate() {
            s.extend((0..secs(0.4)).map(|i| {
                let t = i as f32 / RATE as f32;
                let env = (t * 30.0).min(1.0) * (1.0 - t / 0.45);
                0.2 * env
                    * (1..=6)
                        .map(|h| {
                            (2.0 * std::f32::consts::PI * f * h as f32 * t + k as f32).sin()
                                / h as f32
                        })
                        .sum::<f32>()
            }));
        }
        let mut g = SpeechGate::new(GateConfig::default());
        assert_eq!(run(&mut g, &s).0, 0);
    }

    #[test]
    fn short_voiced_sounds_do_not_open() {
        // A cup set down: a bright ring that dies in 150 ms. A grunt: 100 ms of voice.
        let mut s = room(0.5, 0.002, 8);
        let ring: Vec<f32> = (0..secs(0.15))
            .map(|i| {
                0.5 * (2.0 * std::f32::consts::PI * 1800.0 * i as f32 / RATE as f32).sin()
                    * (-(i as f32) / 600.0).exp()
            })
            .collect();
        mix(&mut s, &ring, secs(0.2));
        s.extend(room(0.5, 0.002, 9));
        s.extend(speechlike(0.10, 0.4));
        s.extend(room(0.8, 0.002, 10));
        let mut g = SpeechGate::new(GateConfig::default());
        assert_eq!(run(&mut g, &s).0, 0);
    }
}
