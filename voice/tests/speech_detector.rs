//! AC-222: "Filter out noise" with the trained speech detector (Silero VAD through whisper.cpp).
//! Needs its model: `OVERSEER_LISTENER_TEST_VAD=<ggml-silero-v6.2.0.bin>` (the daemon downloads it
//! with the speech model, pinned by SHA-256); run explicitly with --ignored.
//!
//! Speech is synthesized with `say` into a temporary folder; the noises are generated. Nothing is
//! recorded and nothing is kept.

use overseer_listener::gate::{GateConfig, SpeechGate};
use overseer_listener::pcm::{FRAME, RATE};
use overseer_listener::synth;
use std::path::PathBuf;

fn model() -> PathBuf {
    std::env::var_os("OVERSEER_LISTENER_TEST_VAD")
        .map(PathBuf::from)
        .expect("set OVERSEER_LISTENER_TEST_VAD to the pinned speech detector")
}

fn gate(model: &Option<PathBuf>) -> SpeechGate {
    let mut g = SpeechGate::new(GateConfig::default());
    if let Some(m) = model {
        g.set_detector(Some(Box::new(overseer_listener::vad::Silero::load(m).expect("the detector loads"))));
    }
    g
}

fn opens(kind: &str, i: u64, model: &Option<PathBuf>) -> usize {
    let scale = [0.5, 1.0, 1.6][(i % 3) as usize];
    let mut s = synth::room(0.5, 0.002, 2000 + i);
    s.extend(synth::noise(kind, i, scale).unwrap());
    let mut g = gate(model);
    synth::run(&mut g, &s).0.min(1)
}

/// Four synthetic noise families, 100 of each at three loudnesses: with
/// the detector the gate opens for far fewer than with the sound checks alone, and AC-164's noises
/// never open it.
#[test]
#[ignore = "requires the pinned speech detector and system voices"]
fn the_detector_keeps_out_body_noise() {
    let with = Some(model());
    let mut report = Vec::new();
    let (mut a, mut b) = (0, 0);
    for kind in synth::BODY_NOISES {
        let x: usize = (0..100).map(|i| opens(kind, i, &with)).sum();
        let y: usize = (0..100).map(|i| opens(kind, i, &None)).sum();
        report.push(format!("{kind}: {x} of 100 with the detector, {y} with the sound checks alone"));
        a += x;
        b += y;
    }
    eprintln!("{}; in all {a} of 400 with the detector, {b} without", report.join("; "));
    assert!(a * 2 <= b, "the detector keeps out at least half of what the sound checks let in: {}", report.join("; "));
    for kind in synth::NOISES {
        assert_eq!((0..100).map(|i| opens(kind, i, &with)).sum::<usize>(), 0, "{kind} with the detector");
    }
}

/// Speech still opens the gate, within AC-164's budget: 300 ms for nine in ten sentences from the
/// first sound, 450 ms at most, in five system voices.
#[test]
#[ignore = "requires the pinned speech detector and system voices"]
fn the_detector_keeps_speech_within_300_ms() {
    let with = Some(model());
    let sentences = [
        "Tell Continuity to use the new wire format.",
        "Stop the phone agent.",
        "What is everyone doing?",
        "Back to Overseer.",
        "Yes, allow it.",
        "Phone and Continuity should both use the new wire format, and someone should write the migration note.",
    ];
    let mut times = Vec::new();
    for voice in ["Daniel", "Eddy (English (US))", "Flo (English (UK))", "Samantha", "Fred"] {
        for text in sentences {
            let Ok(speech) = overseer_listener::speak::say(text, Some(voice), None) else { continue };
            let mut s = synth::room(0.6, 0.002, 5);
            let lead = s.len();
            s.extend(&speech);
            s.extend(synth::room(0.8, 0.002, 6));
            let onset = lead + speech.iter().position(|v| v.abs() > 0.02).unwrap_or(0);
            let mut g = gate(&with);
            let mut first = None;
            for (i, f) in s.chunks_exact(FRAME).enumerate() {
                g.push(f);
                if g.is_open() {
                    first.get_or_insert(i);
                }
            }
            let first = first.unwrap_or_else(|| panic!("{voice}: '{text}' never opened the gate with the detector"));
            times.push(((first + 1) * FRAME) as f32 * 1000.0 / RATE as f32 - onset as f32 * 1000.0 / RATE as f32);
        }
    }
    assert!(times.len() >= 20, "speech in at least four of the voices: {} sentences", times.len());
    times.sort_by(|a, b| a.total_cmp(b));
    let (p90, max) = (times[times.len() * 9 / 10], times[times.len() - 1]);
    eprintln!("with the detector, opening after the first sound: median {:.0} ms, p90 {p90:.0} ms, max {max:.0} ms", times[times.len() / 2]);
    assert!(p90 <= 300.0, "p90 {p90} ms");
    assert!(max <= 450.0, "max {max} ms");
}
