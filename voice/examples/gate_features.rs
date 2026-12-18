//! What the speech gate sees, for speech and for the noises of AC-164 and AC-222, and how often it
//! would open under "Filter out noise" with other numbers: the measurements behind the filter's
//! numbers in docs/rfcs/voice-mode.md. Speech is made by macOS `say` at run time into a temporary
//! folder (deleted); the noises are generated. Nothing is recorded or kept.
//!
//!     cargo run -p overseer-listener --example gate_features

use overseer_listener::gate::{opens, voice_shape, Frame, GateConfig, SpeechGate};
use overseer_listener::pcm::{FRAME, RATE};
use overseer_listener::synth;

/// The frames the gate computes for a sound (they do not depend on the filter's numbers).
fn frames(s: &[f32]) -> Vec<Frame> {
    let mut g = SpeechGate::new(GateConfig::default());
    s.chunks_exact(FRAME).map(|f| g.push(f).0).collect()
}

/// How often the gate opens on these frames with `cfg`, and the first frame it opens at.
fn simulate(frames: &[Frame], cfg: &GateConfig) -> (usize, Option<usize>) {
    let (mut open, mut quiet, mut count, mut first) = (false, 0usize, 0usize, None);
    for i in 0..frames.len() {
        let lo = (i + 1).saturating_sub(cfg.window);
        let window = &frames[lo..=i];
        let active = if cfg.filter { frames[i].voiced } else { frames[i].loud };
        if !open {
            if opens(window, cfg) {
                open = true;
                quiet = 0;
                count += 1;
                first.get_or_insert(i);
            }
        } else if active {
            quiet = 0;
        } else {
            quiet += 1;
            if quiet >= cfg.hangover {
                open = false;
            }
        }
    }
    (count, first)
}

struct Sample {
    kind: String,
    frames: Vec<Frame>,
    /// For speech: the frame where its first sound begins.
    onset: Option<usize>,
    /// The sound itself, for the trained detector.
    audio: Vec<f32>,
}

fn main() {
    let mut noise: Vec<Sample> = Vec::new();
    for kind in synth::NOISES.iter().chain(synth::BODY_NOISES) {
        for i in 0..100u64 {
            let scale = [0.5, 1.0, 1.6][(i % 3) as usize];
            let mut s = synth::room(0.5, 0.002, 1000 + i);
            s.extend(synth::noise(kind, i, scale).unwrap());
            noise.push(Sample { kind: kind.to_string(), frames: frames(&s), onset: None, audio: s });
        }
    }
    let mut speech: Vec<Sample> = Vec::new();
    for i in 0..30 {
        let mut s = synth::room(0.5, 0.002, 3000 + i);
        let lead = s.len();
        s.extend(synth::speechlike(0.6 + 0.1 * i as f32, 0.2 + 0.02 * i as f32));
        s.extend(synth::room(0.8, 0.002, 4000 + i));
        speech.push(Sample { kind: "speechlike".into(), frames: frames(&s), onset: Some(lead / FRAME), audio: s });
    }
    let sentences = [
        "Tell Continuity to use the new wire format.",
        "Stop the phone agent.",
        "What is everyone doing?",
        "Back to Overseer.",
        "Yes, allow it.",
        "Go.",
        "No.",
        "Stop.",
        "Phone and Continuity should both use the new wire format, and someone should write the migration note.",
    ];
    for voice in ["Daniel", "Eddy (English (US))", "Flo (English (UK))", "Samantha", "Fred", "Grandpa (English (US))", "Shelley (English (UK))", "Rishi", "Karen"] {
        for text in sentences {
            let Ok(said) = overseer_listener::speak::say(text, Some(voice), None) else { continue };
            let mut s = synth::room(0.6, 0.002, 5);
            let lead = s.len() + said.iter().position(|v| v.abs() > 0.02).unwrap_or(0);
            s.extend(&said);
            s.extend(synth::room(0.8, 0.002, 6));
            speech.push(Sample { kind: format!("say {voice}: {text}"), frames: frames(&s), onset: Some(lead / FRAME), audio: s });
        }
    }
    // The shape the gate without the filter's checks saw when it opened, by kind.
    let old = GateConfig { clean_voicing: 0.0, smooth_share: 0.0, min_pitch_hz: 0.0, min_run: 0, ring_check: false, min_crossings: 0.0, burst_db: 0.0, ..GateConfig::default() };
    let q = |mut v: Vec<f32>| {
        v.sort_by(|a, b| a.total_cmp(b));
        if v.is_empty() {
            return "-".to_string();
        }
        let at = |p: f32| v[((v.len() - 1) as f32 * p) as usize];
        format!("{:.2}/{:.2}/{:.2}/{:.2}/{:.2}", at(0.0), at(0.1), at(0.5), at(0.9), at(1.0))
    };
    let mut kinds: Vec<String> = noise.iter().map(|s| s.kind.clone()).collect();
    kinds.dedup();
    kinds.push("speechlike".into());
    kinds.push("say".into());
    println!("what the gate saw when it opened without the filter's checks (min/p10/median/p90/max)");
    for kind in &kinds {
        let mut shapes = Vec::new();
        for s in noise.iter().chain(&speech).filter(|s| &s.kind == kind || (kind == "say" && s.kind.starts_with("say "))) {
            if let (_, Some(at)) = simulate(&s.frames, &old) {
                let lo = (at + 1).saturating_sub(old.window);
                shapes.push(voice_shape(&s.frames[lo..=at], &old));
            }
        }
        if shapes.is_empty() {
            println!("{kind:13} opened    0");
            continue;
        }
        println!(
            "{kind:13} opened {:4} | voicing {} | smooth {} | pitch {} | run {} | rings {:.2} | crossings {} | burst {}",
            shapes.len(),
            q(shapes.iter().map(|v| v.voicing).collect()),
            q(shapes.iter().map(|v| v.smooth).collect()),
            q(shapes.iter().map(|v| v.pitch_hz).collect()),
            q(shapes.iter().map(|v| v.run as f32).collect()),
            shapes.iter().filter(|v| v.rings).count() as f32 / shapes.len() as f32,
            q(shapes.iter().map(|v| v.crossings).collect()),
            q(shapes.iter().map(|v| v.burst_db.max(-30.0)).collect()),
        );
    }
    // A grid of the filter's numbers: openings for the noises (all, and the body noises), speech
    // missed, and the opening time for `say` speech from its first sound.
    println!("\nclean smooth ring cross burst run pitch | noise opens (of {}) body | speech missed (of {}) | say ms p50/p90/max", noise.len(), speech.len());
    let mut rows = Vec::new();
    for clean in [0.0f32, 0.55, 0.6] {
        for share in [0.0f32, 0.5, 0.6] {
            for ring in [false, true] {
                for cross in [0.0f32, 2.5, 3.0] {
                    for burst in [0.0f32, 3.0, 6.0] {
                        for run in [0usize, 3] {
                            for pitch in [0.0f32, 75.0] {
                                let cfg = GateConfig { clean_voicing: clean, smooth_share: share, ring_check: ring, min_crossings: cross, burst_db: burst, min_run: run, min_pitch_hz: pitch, ..GateConfig::default() };
                                let opened: Vec<usize> = noise.iter().map(|s| simulate(&s.frames, &cfg).0.min(1)).collect();
                                let noise_opens: usize = opened.iter().sum();
                                let body_opens: usize = noise.iter().zip(&opened).filter(|(s, _)| synth::BODY_NOISES.contains(&s.kind.as_str())).map(|(_, o)| o).sum();
                                let mut missed = Vec::new();
                                let mut times = Vec::new();
                                for s in &speech {
                                    match simulate(&s.frames, &cfg).1 {
                                        None => missed.push(s.kind.clone()),
                                        Some(at) if s.kind.starts_with("say ") => times.push(((at + 1) as f32 - s.onset.unwrap() as f32) * FRAME as f32 * 1000.0 / RATE as f32),
                                        _ => {}
                                    }
                                }
                                times.sort_by(|a, b| a.total_cmp(b));
                                let at = |p: f32| times.get(((times.len().max(1) - 1) as f32 * p) as usize).copied().unwrap_or(f32::NAN);
                                let by_kind: Vec<String> = synth::BODY_NOISES.iter().map(|k| format!("{k} {}", noise.iter().zip(&opened).filter(|(s, _)| s.kind == *k).map(|(_, o)| o).sum::<usize>())).collect();
                                rows.push((missed.len(), noise_opens, at(0.9), format!("{clean:.2} {share:.2} {ring} {cross:.1} {burst:.0} {run} {pitch:.0} | {noise_opens:4} {body_opens:4} ({}) | {:3} | {:.0}/{:.0}/{:.0}{}", by_kind.join(", "), missed.len(), at(0.5), at(0.9), at(1.0), if missed.is_empty() { String::new() } else { format!(" missed: {}", missed.iter().take(6).cloned().collect::<Vec<_>>().join("; ")) })));
                            }
                        }
                    }
                }
            }
        }
    }
    rows.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)).then(a.2.total_cmp(&b.2)));
    for r in rows.iter().take(50) {
        println!("{}", r.3);
    }
    let d = GateConfig::default();
    let key = format!("{:.2} {:.2} {} {:.1} {:.0} {} {:.0} |", d.clean_voicing, d.smooth_share, d.ring_check, d.min_crossings, d.burst_db, d.min_run, d.min_pitch_hz);
    println!("\nthe defaults: {}", rows.iter().find(|r| r.3.starts_with(&key)).map(|r| r.3.as_str()).unwrap_or("not in the grid"));
    // The `say` sentences the defaults miss, with what the gate saw.
    for s in &speech {
        if simulate(&s.frames, &d).1.is_none() {
            if let (_, Some(at)) = simulate(&s.frames, &old) {
                let lo = (at + 1).saturating_sub(old.window);
                println!("missed by the defaults: {} {:?}", s.kind, voice_shape(&s.frames[lo..=at], &old));
            }
        }
    }
    // The trained speech detector (Silero VAD through whisper.cpp), when its model is given:
    // `OVERSEER_LISTENER_TEST_VAD=<ggml-silero-v6.2.0.bin>`. Scored at every frame where the gate's
    // basic checks pass, over the latest `vad_ms` of sound, as the listener does.
    let Some(model) = std::env::var_os("OVERSEER_LISTENER_TEST_VAD") else {
        println!("\n(no OVERSEER_LISTENER_TEST_VAD: the trained detector is not measured)");
        return;
    };
    let mut det = overseer_listener::vad::Silero::load(std::path::Path::new(&model)).expect("the speech detector loads");
    use overseer_listener::vad::SpeechDetector;
    let cfg0 = GateConfig::default();
    let keep = cfg0.vad_ms * RATE as usize / 1000;
    let started = std::time::Instant::now();
    let mut calls = 0usize;
    let mut scores = |smp: &Sample| -> Vec<Option<Vec<f32>>> {
        (0..smp.frames.len())
            .map(|i| {
                let lo = (i + 1).saturating_sub(cfg0.window);
                if !overseer_listener::gate::base(&smp.frames[lo..=i], &cfg0) {
                    return None;
                }
                let end = ((i + 1) * FRAME).min(smp.audio.len());
                calls += 1;
                Some(det.probabilities(&smp.audio[end.saturating_sub(keep)..end]).expect("scores"))
            })
            .collect()
    };
    let noise_scores: Vec<Vec<Option<Vec<f32>>>> = noise.iter().map(&mut scores).collect();
    let speech_scores: Vec<Vec<Option<Vec<f32>>>> = speech.iter().map(&mut scores).collect();
    println!("\nspeech detector: {calls} scorings in {:.1} s ({:.2} ms each)", started.elapsed().as_secs_f32(), started.elapsed().as_secs_f32() * 1000.0 / calls.max(1) as f32);
    // Opening with the detector deciding: the basic checks, the sound checks if asked, the scores.
    let run = |smp: &Sample, sc: &[Option<Vec<f32>>], cfg: &GateConfig| -> (usize, Option<usize>) {
        let (mut open, mut quiet, mut count, mut first) = (false, 0usize, 0usize, None);
        for i in 0..smp.frames.len() {
            let lo = (i + 1).saturating_sub(cfg.window);
            let window = &smp.frames[lo..=i];
            if !open {
                let ok = sc[i].as_ref().is_some_and(|p| overseer_listener::gate::speech_scored(p, cfg))
                    && (!cfg.shape_with_vad || overseer_listener::gate::modal_voice(window, cfg));
                if ok {
                    open = true;
                    quiet = 0;
                    count += 1;
                    first.get_or_insert(i);
                }
            } else if smp.frames[i].voiced {
                quiet = 0;
            } else {
                quiet += 1;
                if quiet >= cfg.hangover {
                    open = false;
                }
            }
        }
        (count, first)
    };
    println!("threshold recent needed shape | noise opens (of {}) body | speech missed (of {}) | say ms p50/p90/max", noise.len(), speech.len());
    let mut rows = Vec::new();
    for t in [0.3f32, 0.5, 0.7, 0.85] {
        for (recent, needed) in [(6usize, 1usize), (6, 2), (6, 3), (4, 2), (8, 4), (10, 5)] {
            for shape in [false, true] {
                let cfg = GateConfig { vad_threshold: t, vad_recent: recent, vad_needed: needed, shape_with_vad: shape, ..GateConfig::default() };
                let opened: Vec<usize> = noise.iter().zip(&noise_scores).map(|(smp, sc)| run(smp, sc, &cfg).0.min(1)).collect();
                let noise_opens: usize = opened.iter().sum();
                let by_kind: Vec<String> = synth::NOISES.iter().chain(synth::BODY_NOISES).map(|k| (k, noise.iter().zip(&opened).filter(|(smp, _)| smp.kind == *k).map(|(_, o)| o).sum::<usize>())).filter(|(_, n)| *n > 0).map(|(k, n)| format!("{k} {n}")).collect();
                let body: usize = noise.iter().zip(&opened).filter(|(smp, _)| synth::BODY_NOISES.contains(&smp.kind.as_str())).map(|(_, o)| o).sum();
                let mut missed = Vec::new();
                let mut times = Vec::new();
                for (smp, sc) in speech.iter().zip(&speech_scores) {
                    match run(smp, sc, &cfg).1 {
                        None => missed.push(smp.kind.clone()),
                        Some(at) if smp.kind.starts_with("say ") => times.push(((at + 1) as f32 - smp.onset.unwrap() as f32) * FRAME as f32 * 1000.0 / RATE as f32),
                        _ => {}
                    }
                }
                times.sort_by(|a, b| a.total_cmp(b));
                let at = |p: f32| times.get(((times.len().max(1) - 1) as f32 * p) as usize).copied().unwrap_or(f32::NAN);
                rows.push((missed.len(), noise_opens, at(0.9), format!("{t:.2} {recent} {needed} {shape} | {noise_opens:4} {body:4} ({}) | {:3} | {:.0}/{:.0}/{:.0}{}", by_kind.join(", "), missed.len(), at(0.5), at(0.9), at(1.0), if missed.is_empty() { String::new() } else { format!(" missed: {}", missed.iter().take(6).cloned().collect::<Vec<_>>().join("; ")) })));
            }
        }
    }
    rows.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)).then(a.2.total_cmp(&b.2)));
    for r in &rows {
        println!("{}", r.3);
    }
    let d = GateConfig::default();
    let key = format!("{:.2} {} {} {} |", d.vad_threshold, d.vad_recent, d.vad_needed, d.shape_with_vad);
    println!("\nthe defaults with the detector: {}", rows.iter().find(|r| r.3.starts_with(&key)).map(|r| r.3.as_str()).unwrap_or("not in the grid"));
}
