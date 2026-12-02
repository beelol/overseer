//! Made-up sound for tests and for the simulated voice (`OVERSEER_VOICE_SIMULATE=1`): noises that
//! must never open the speech gate, and a speech-like sound that must. Nothing here is a recording
//! and nothing is written to disk. Real test speech comes from `say`, made at test time.

use crate::gate::{GateEvent, SpeechGate};
use crate::pcm::{FRAME, RATE};
use std::f32::consts::PI;

/// A small deterministic noise source, so tests never depend on luck.
pub struct Noise(u64);
impl Noise {
    pub fn new(seed: u64) -> Self {
        Self(
            seed.wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407),
        )
    }
    pub fn next(&mut self) -> f32 {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        ((self.0 >> 33) as f32 / (1u64 << 31) as f32) * 2.0 - 1.0
    }
}

pub fn secs(s: f32) -> usize {
    (s * RATE as f32) as usize
}

pub fn mix(a: &mut [f32], b: &[f32], at: usize) {
    for (i, v) in b.iter().enumerate() {
        if let Some(x) = a.get_mut(at + i) {
            *x += v;
        }
    }
}

/// Feeds sound through a gate; returns how often it opened, the frame of the first opening and the
/// highest level the mark would have shown.
pub fn run(gate: &mut SpeechGate, s: &[f32]) -> (usize, Option<usize>, f32) {
    let mut opens = 0;
    let mut first_open = None;
    let mut max_level: f32 = 0.0;
    for (i, f) in s.chunks_exact(FRAME).enumerate() {
        let (_, ev) = gate.push(f);
        if let Some(GateEvent::Open { .. }) = ev {
            opens += 1;
            first_open.get_or_insert(i);
        }
        max_level = max_level.max(gate.level());
    }
    (opens, first_open, max_level)
}

/// Room tone: quiet broadband noise.
pub fn room(dur: f32, amp: f32, seed: u64) -> Vec<f32> {
    let mut n = Noise::new(seed);
    (0..secs(dur)).map(|_| amp * n.next()).collect()
}

/// A vowel-like sound: a gliding pitch with harmonics and a formant, in syllables of 250 ms.
pub fn speechlike(dur: f32, amp: f32) -> Vec<f32> {
    let mut phase = 0.0f32;
    (0..secs(dur))
        .map(|i| {
            let t = i as f32 / RATE as f32;
            let pitch =
                140.0 + 30.0 * (2.0 * PI * 1.3 * t).sin() + 10.0 * (2.0 * PI * 3.1 * t).sin();
            phase += 2.0 * PI * pitch / RATE as f32;
            let syllable = (0.55 + 0.45 * (2.0 * PI * 4.0 * t).sin()).max(0.1);
            let v: f32 = (1..=12)
                .map(|h| {
                    (h as f32 * phase).sin()
                        * (1.0 / h as f32)
                        * if (500.0..1500.0).contains(&(h as f32 * pitch)) {
                            2.0
                        } else {
                            1.0
                        }
                })
                .sum();
            amp * syllable * v / 3.0
        })
        .collect()
}

/// Short broadband clicks, `per_s` a second: typing is about 8, taps on a desk about 2.
pub fn clicks(dur: f32, per_s: f32, amp: f32, seed: u64) -> Vec<f32> {
    let mut n = Noise::new(seed);
    let mut out = room(dur, 0.0005, seed + 1);
    let every = (RATE as f32 / per_s) as usize;
    let mut at = every / 3;
    while at + 400 < out.len() {
        let burst: Vec<f32> = (0..240)
            .map(|i| amp * n.next() * (-(i as f32) / 40.0).exp())
            .collect();
        mix(&mut out, &burst, at);
        at += every + (n.next().abs() * every as f32 * 0.5) as usize;
    }
    out
}

/// A chair scraping: rough, band-limited noise for most of a second.
pub fn chair(amp: f32, seed: u64) -> Vec<f32> {
    let mut n = Noise::new(seed);
    let mut lp = 0.0f32;
    let mut out = room(0.3, 0.0005, seed);
    out.extend((0..secs(0.8)).map(|i| {
        let t = i as f32 / RATE as f32;
        lp += 0.2 * (n.next() - lp);
        amp * lp
            * (0.5 + 0.5 * (2.0 * PI * 23.0 * t).sin().abs())
            * (t * 8.0).min(1.0)
            * (1.0 - t / 0.8)
    }));
    out.extend(room(0.4, 0.0005, seed + 1));
    out
}

/// A door closing: a low thud with a short rattle.
pub fn door(amp: f32, seed: u64) -> Vec<f32> {
    let mut n = Noise::new(seed);
    let mut out = room(0.3, 0.0005, seed);
    out.extend((0..secs(0.5)).map(|i| {
        let t = i as f32 / RATE as f32;
        amp * ((2.0 * PI * 70.0 * t).sin() * (-t * 12.0).exp() + 0.3 * n.next() * (-t * 30.0).exp())
    }));
    out.extend(room(0.4, 0.0005, seed + 1));
    out
}

/// A cup set down: a bright ring that dies in about 150 ms.
pub fn cup(amp: f32) -> Vec<f32> {
    let mut out = room(0.3, 0.0005, 3);
    out.extend((0..secs(0.4)).map(|i| {
        amp * (2.0 * PI * 1800.0 * i as f32 / RATE as f32).sin() * (-(i as f32) / 600.0).exp()
    }));
    out.extend(room(0.3, 0.0005, 4));
    out
}

/// A cough: two bursts of rough noise, 350 ms together, with no steady pitch.
pub fn cough(amp: f32, seed: u64) -> Vec<f32> {
    let mut n = Noise::new(seed);
    let mut out = room(0.3, 0.0005, seed);
    for len in [0.18f32, 0.17] {
        let mut lp = 0.0f32;
        out.extend((0..secs(len)).map(|i| {
            let t = i as f32 / RATE as f32;
            lp += 0.5 * (n.next() - lp);
            amp * lp * (t * 60.0).min(1.0) * (-t * 10.0).exp()
        }));
        out.extend(room(0.06, 0.0005, seed + 2));
    }
    out.extend(room(0.3, 0.0005, seed + 1));
    out
}

/// A breathy laugh: four short bursts of breath.
pub fn laugh(amp: f32, seed: u64) -> Vec<f32> {
    let mut n = Noise::new(seed);
    let mut out = room(0.2, 0.0005, seed);
    for _ in 0..4 {
        let mut lp = 0.0f32;
        out.extend((0..secs(0.12)).map(|i| {
            let t = i as f32 / RATE as f32;
            lp += 0.35 * (n.next() - lp);
            amp * lp * (t * 50.0).min(1.0) * (1.0 - t / 0.12)
        }));
        out.extend(room(0.1, 0.0005, seed + 3));
    }
    out.extend(room(0.3, 0.0005, seed + 1));
    out
}

/// A fan: steady broadband noise.
pub fn fan(dur: f32, amp: f32, seed: u64) -> Vec<f32> {
    room(dur, amp, seed)
}

/// Music: steady harmonic notes, a new one every 400 ms.
pub fn music(dur: f32, amp: f32) -> Vec<f32> {
    let notes = [220.0f32, 261.6, 329.6, 392.0, 293.7, 246.9];
    let mut s = Vec::new();
    for (k, f) in notes
        .iter()
        .cycle()
        .take((dur / 0.4).ceil() as usize)
        .enumerate()
    {
        s.extend((0..secs(0.4)).map(|i| {
            let t = i as f32 / RATE as f32;
            let env = (t * 30.0).min(1.0) * (1.0 - t / 0.45);
            amp * env
                * (1..=6)
                    .map(|h| (2.0 * PI * f * h as f32 * t + k as f32).sin() / h as f32)
                    .sum::<f32>()
        }));
    }
    s
}

/// A two-pole resonator (a formant, or a mode of a desk), run over `x`.
fn resonate(x: &[f32], hz: f32, bandwidth: f32) -> Vec<f32> {
    let r = (-PI * bandwidth / RATE as f32).exp();
    let c = 2.0 * r * (2.0 * PI * hz / RATE as f32).cos();
    let (mut y1, mut y2) = (0.0f32, 0.0f32);
    let gain = 1.0 - r;
    x.iter()
        .map(|&v| {
            let y = gain * v + c * y1 - r * r * y2;
            y2 = y1;
            y1 = y;
            y
        })
        .collect()
}

/// Rough voice: glottal-like pulses whose period wanders by `jitter` (a share, per period) and
/// whose strength by `shimmer`, around `f0`: the voicing of a burp, a throat clear or a cough's
/// tail. Speech is modal voice, whose period moves by well under 2% from one cycle to the next.
fn rough_voice(n: usize, f0: f32, jitter: f32, shimmer: f32, rng: &mut Noise) -> Vec<f32> {
    let mut out = vec![0.0f32; n];
    let mut at = 0.0f32;
    while (at as usize) < n {
        let period = RATE as f32 / f0 * (1.0 + jitter * rng.next());
        let strength = 1.0 + shimmer * rng.next();
        // A pulse that rises and falls in about a third of the period.
        let len = ((period * 0.35) as usize).max(2);
        for k in 0..len {
            if let Some(v) = out.get_mut(at as usize + k) {
                *v += strength * (PI * k as f32 / len as f32).sin();
            }
        }
        at += period.max(8.0);
    }
    out
}

/// One envelope over `n` samples: a rise in `rise` s, a fall in the last `fall` s.
fn hump(n: usize, rise: f32, fall: f32) -> impl Fn(usize) -> f32 {
    let (r, f) = (secs(rise).max(1), secs(fall).max(1));
    move |i| (i as f32 / r as f32).min(1.0) * ((n - i.min(n)) as f32 / f as f32).min(1.0)
}

fn peak(x: &[f32]) -> f32 {
    x.iter().fold(0.0f32, |m, v| m.max(v.abs())).max(1e-6)
}

/// A burp: rough, low voice (60 to 130 Hz, its period wandering by a fifth from cycle to cycle)
/// through one low resonance, a single hump of a third to most of a second. The owner's first
/// quiet-room check had one become "Go!".
pub fn burp(amp: f32, seed: u64) -> Vec<f32> {
    let mut n = Noise::new(seed);
    let dur = 0.35 + 0.45 * n.next().abs();
    let f0 = 60.0 + 70.0 * n.next().abs();
    let len = secs(dur);
    let src = rough_voice(len, f0, 0.22, 0.35, &mut n);
    let low = resonate(&src, 300.0 + 250.0 * n.next().abs(), 120.0);
    let env = hump(len, 0.04, 0.12);
    let p = peak(&low);
    let mut out = room(0.3, 0.0005, seed);
    out.extend((0..len).map(|i| amp * env(i) * (low[i] / p + 0.08 * n.next())));
    out.extend(room(0.4, 0.0005, seed + 1));
    out
}

/// Clearing the throat: two rough, breathy pushes of about 200 ms, creaky voice under turbulent
/// noise. The owner's first quiet-room check had one become "and move."
pub fn throat_clear(amp: f32, seed: u64) -> Vec<f32> {
    let mut n = Noise::new(seed);
    let mut out = room(0.3, 0.0005, seed);
    for part in 0..2u64 {
        let len = secs(0.16 + 0.1 * n.next().abs());
        let creak = rough_voice(len, 70.0 + 60.0 * n.next().abs(), 0.3, 0.5, &mut n);
        let creak = resonate(&creak, 450.0 + 200.0 * n.next().abs(), 150.0);
        let breath: Vec<f32> = (0..len).map(|_| n.next()).collect();
        let breath = resonate(&breath, 1400.0 + 600.0 * n.next().abs(), 1200.0);
        let (cp, bp) = (peak(&creak), peak(&breath));
        let env = hump(len, 0.03, 0.08);
        let strength = if part == 0 { 0.7 } else { 1.0 };
        out.extend((0..len).map(|i| amp * strength * env(i) * (0.7 * creak[i] / cp + 0.5 * breath[i] / bp)));
        out.extend(room(0.05, 0.0005, seed + 2 + part));
    }
    out.extend(room(0.3, 0.0005, seed + 1));
    out
}

/// A cough with voice in it: a loud broadband burst, then a short, rough, vowel-like tail (a pitch
/// of 180 to 400 Hz that wanders by more than a tenth from cycle to cycle). The owner saw coughs
/// move the mark.
pub fn voiced_cough(amp: f32, seed: u64) -> Vec<f32> {
    let mut n = Noise::new(seed);
    let mut out = room(0.3, 0.0005, seed);
    let burst = secs(0.04);
    let tail = secs(0.12 + 0.13 * n.next().abs());
    let voice = rough_voice(tail, 180.0 + 220.0 * n.next().abs(), 0.14, 0.4, &mut n);
    let f1 = resonate(&voice, 650.0 + 150.0 * n.next().abs(), 160.0);
    let f2 = resonate(&voice, 1300.0 + 300.0 * n.next().abs(), 220.0);
    let vowel: Vec<f32> = f1.iter().zip(&f2).map(|(a, b)| a + 0.6 * b).collect();
    let vp = peak(&vowel);
    let mut lp = 0.0f32;
    out.extend((0..burst).map(|i| {
        lp += 0.6 * (n.next() - lp);
        amp * lp * 2.0 * (-(i as f32) / burst as f32 * 2.0).exp()
    }));
    let env = hump(tail, 0.01, 0.1);
    out.extend((0..tail).map(|i| {
        lp += 0.4 * (n.next() - lp);
        let t = i as f32 / tail as f32;
        amp * env(i) * (0.55 * vowel[i] / vp + 0.5 * lp * (1.0 - t))
    }));
    out.extend(room(0.4, 0.0005, seed + 1));
    out
}

/// Knocking on a desk: two to four knocks a quarter of a second apart, each a sharp click that
/// rings in two or three of the desk's modes (inharmonic, 120 to 800 Hz) for 40 to 140 ms. The
/// owner saw some desk taps move the mark.
pub fn knocks(amp: f32, seed: u64) -> Vec<f32> {
    let mut n = Noise::new(seed);
    let mut out = room(0.3, 0.0005, seed);
    let modes: Vec<(f32, f32)> = (0..3)
        .map(|k| (120.0 + 680.0 * n.next().abs() + 60.0 * k as f32, 0.04 + 0.1 * n.next().abs()))
        .collect();
    let count = 2 + (n.next().abs() * 3.0) as usize;
    for _ in 0..count {
        let len = secs(0.06 + 0.2 * n.next().abs());
        let strength = 0.6 + 0.4 * n.next().abs();
        out.extend((0..len).map(|i| {
            let t = i as f32 / RATE as f32;
            let click = if i < 40 { n.next() * (1.0 - i as f32 / 40.0) } else { 0.0 };
            let ring: f32 = modes
                .iter()
                .enumerate()
                .map(|(k, (hz, decay))| (2.0 * PI * hz * t + k as f32).sin() * (-t / decay).exp() / (k + 1) as f32)
                .sum();
            amp * strength * (0.6 * click + 0.6 * ring)
        }));
    }
    out.extend(room(0.4, 0.0005, seed + 1));
    out
}

/// Every noise the gate must reject (AC-164, AC-222), by name, at a given seed and loudness scale.
pub fn noise(kind: &str, seed: u64, scale: f32) -> Option<Vec<f32>> {
    Some(match kind {
        "taps" => clicks(4.0, 2.0, 0.8 * scale, seed),
        "clicks" => clicks(4.0, 5.0, 0.5 * scale, seed),
        "typing" => clicks(4.0, 8.0, 0.3 * scale, seed),
        "chair" => chair(0.5 * scale, seed),
        "door" => door(0.8 * scale, seed),
        "cup" => cup(0.5 * scale),
        "cough" => cough(0.8 * scale, seed),
        "laugh" => laugh(0.6 * scale, seed),
        "fan" => fan(4.0, 0.08 * scale, seed),
        "music" => music(4.0, 0.2 * scale),
        "burp" => burp(0.6 * scale, seed),
        "throat" => throat_clear(0.6 * scale, seed),
        "voiced-cough" => voiced_cough(0.7 * scale, seed),
        "knocks" => knocks(0.7 * scale, seed),
        _ => return None,
    })
}

/// The noises of AC-164's list.
pub const NOISES: &[&str] = &[
    "taps", "clicks", "typing", "chair", "door", "cup", "cough", "laugh", "fan", "music",
];

/// The sounds of the owner's first quiet-room check that moved the mark or became
/// words: rough voice (a burp, a throat clear, a cough with voice in it) and a desk's ringing
/// knocks. With "Filter out noise" on (AC-222) none of them opens the gate.
pub const BODY_NOISES: &[&str] = &["burp", "throat", "voiced-cough", "knocks"];
