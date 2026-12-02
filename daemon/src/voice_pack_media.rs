//! Bounded format and duration checks for voice pack clips (AC-327, AC-287's limits).
//!
//! A clip is accepted only when its bytes are what its extension says: a RIFF/WAVE file with a
//! plain PCM or float `fmt ` chunk and a `data` chunk, or an MPEG Layer III stream (an optional
//! ID3v2 tag, then frames). The duration comes from the headers alone: the WAV data size over its
//! byte rate, or the sum of the MP3 frames' samples. Nothing is decoded and nothing is played.
use anyhow::{bail, Result};

/// The longest a clip may be (AC-287).
pub const MAX_SECONDS: f64 = 15.0;

/// The clip's duration in seconds, or why it is refused. `ext` is the lower-case extension.
pub fn probe(ext: &str, bytes: &[u8]) -> Result<f64> {
    let seconds = match ext {
        "wav" => wav_seconds(bytes)?,
        "mp3" => mp3_seconds(bytes)?,
        _ => bail!("only .wav and .mp3 clips are supported"),
    };
    if !(seconds > 0.0) {
        bail!("the clip is empty");
    }
    if seconds > MAX_SECONDS {
        bail!("the clip is longer than 15 seconds");
    }
    Ok(seconds)
}

fn u16le(b: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([b[at], b[at + 1]])
}
fn u32le(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
}

fn wav_seconds(b: &[u8]) -> Result<f64> {
    if b.len() < 12 || &b[0..4] != b"RIFF" || &b[8..12] != b"WAVE" {
        bail!("not a WAV file");
    }
    let mut at = 12usize;
    let mut byte_rate: Option<u32> = None;
    let mut data: Option<usize> = None;
    // At most a few hundred chunks before the data; a file with more is refused.
    for _ in 0..512 {
        if at + 8 > b.len() {
            break;
        }
        let id = &b[at..at + 4];
        let size = u32le(b, at + 4) as usize;
        let body = at + 8;
        if id == b"fmt " {
            if size < 16 || body + 16 > b.len() {
                bail!("the WAV format chunk is malformed");
            }
            let format = u16le(b, body);
            let channels = u16le(b, body + 2) as u32;
            let rate = u32le(b, body + 4);
            let declared = u32le(b, body + 8);
            let bits = u16le(b, body + 14) as u32;
            if !matches!(format, 1 | 3 | 0xFFFE) {
                bail!("the WAV encoding is not PCM or float");
            }
            if !(1..=8).contains(&channels)
                || !(8_000..=192_000).contains(&rate)
                || !matches!(bits, 8 | 16 | 24 | 32)
                || declared != rate * channels * bits / 8
            {
                bail!("the WAV format is unsupported");
            }
            byte_rate = Some(declared);
        } else if id == b"data" {
            if byte_rate.is_none() {
                bail!("the WAV data comes before its format");
            }
            // A streaming writer may leave the size open; count only bytes that are there.
            data = Some(size.min(b.len().saturating_sub(body)));
            break;
        }
        at = match body.checked_add(size).and_then(|e| e.checked_add(size & 1)) {
            Some(next) => next,
            None => bail!("the WAV chunk sizes are malformed"),
        };
    }
    match (byte_rate, data) {
        (Some(rate), Some(len)) if rate > 0 => Ok(len as f64 / rate as f64),
        _ => bail!("the WAV file has no audio data"),
    }
}

const MPEG1_L3_KBPS: [u32; 15] = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MPEG2_L3_KBPS: [u32; 15] = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

/// One MPEG Layer III frame header at `at`: its length in bytes and its duration in seconds.
fn mp3_frame(b: &[u8], at: usize) -> Option<(usize, f64)> {
    if at + 4 > b.len() || b[at] != 0xFF || b[at + 1] & 0xE0 != 0xE0 {
        return None;
    }
    let version = (b[at + 1] >> 3) & 3; // 3 = MPEG-1, 2 = MPEG-2, 0 = MPEG-2.5
    let layer = (b[at + 1] >> 1) & 3; // 1 = Layer III
    let bitrate_index = (b[at + 2] >> 4) as usize;
    let rate_index = ((b[at + 2] >> 2) & 3) as usize;
    let padding = ((b[at + 2] >> 1) & 1) as usize;
    if version == 1 || layer != 1 || bitrate_index == 0 || bitrate_index == 15 || rate_index == 3 {
        return None;
    }
    let (kbps, rate, samples, factor) = match version {
        3 => (MPEG1_L3_KBPS[bitrate_index], [44_100, 48_000, 32_000][rate_index], 1152.0, 144),
        2 => (MPEG2_L3_KBPS[bitrate_index], [22_050, 24_000, 16_000][rate_index], 576.0, 72),
        _ => (MPEG2_L3_KBPS[bitrate_index], [11_025, 12_000, 8_000][rate_index], 576.0, 72),
    };
    let len = factor * kbps as usize * 1000 / rate as usize + padding;
    (len >= 4).then_some((len, samples / rate as f64))
}

fn mp3_seconds(b: &[u8]) -> Result<f64> {
    let mut at = 0usize;
    if b.len() >= 10 && &b[0..3] == b"ID3" {
        let size = b[6..10]
            .iter()
            .fold(0usize, |acc, x| (acc << 7) | (*x as usize & 0x7F));
        let footer = if b[5] & 0x10 != 0 { 10 } else { 0 };
        at = 10 + size + footer;
    }
    let mut seconds = 0.0;
    let mut frames = 0usize;
    while let Some((len, dur)) = mp3_frame(b, at) {
        if at + len > b.len() {
            // A last frame cut short still plays; count it and stop.
            seconds += dur;
            frames += 1;
            break;
        }
        seconds += dur;
        frames += 1;
        at += len;
        if frames > 1_000_000 {
            bail!("the MP3 stream is malformed");
        }
    }
    if frames == 0 {
        bail!("not an MP3 Layer III file");
    }
    // Only an ID3v1 tag or nothing may follow the frames.
    let rest = &b[at.min(b.len())..];
    if !(rest.is_empty() || (rest.len() == 128 && rest.starts_with(b"TAG"))) {
        bail!("the MP3 stream has unreadable data after its frames");
    }
    Ok(seconds)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wav(seconds: f64) -> Vec<u8> {
        let rate = 8000u32;
        let data = (rate as f64 * seconds) as u32;
        let mut b = Vec::new();
        b.extend_from_slice(b"RIFF");
        b.extend_from_slice(&(36 + data).to_le_bytes());
        b.extend_from_slice(b"WAVEfmt ");
        b.extend_from_slice(&16u32.to_le_bytes());
        b.extend_from_slice(&1u16.to_le_bytes());
        b.extend_from_slice(&1u16.to_le_bytes());
        b.extend_from_slice(&rate.to_le_bytes());
        b.extend_from_slice(&rate.to_le_bytes());
        b.extend_from_slice(&1u16.to_le_bytes());
        b.extend_from_slice(&8u16.to_le_bytes());
        b.extend_from_slice(b"data");
        b.extend_from_slice(&data.to_le_bytes());
        b.resize(b.len() + data as usize, 0x80);
        b
    }

    fn mp3(frames: usize) -> Vec<u8> {
        // MPEG-1 Layer III, 128 kbit/s, 44.1 kHz, no padding: 417-byte frames of 1152 samples.
        let mut b = b"ID3\x03\x00\x00\x00\x00\x00\x00".to_vec();
        for _ in 0..frames {
            let mut f = vec![0u8; 417];
            f[..4].copy_from_slice(&[0xFF, 0xFB, 0x90, 0x00]);
            b.extend(f);
        }
        b
    }

    #[test]
    fn wav_and_mp3_durations_come_from_their_headers() {
        assert!((probe("wav", &wav(0.5)).unwrap() - 0.5).abs() < 0.01);
        let one_second = (44_100.0f64 / 1152.0).ceil() as usize;
        assert!((probe("mp3", &mp3(one_second)).unwrap() - 1.0).abs() < 0.05);
    }

    #[test]
    fn overlong_mismatched_and_malformed_clips_are_refused() {
        assert!(probe("wav", &wav(15.5)).unwrap_err().to_string().contains("15 seconds"));
        assert!(probe("mp3", &wav(0.5)).is_err(), "a WAV named .mp3");
        assert!(probe("wav", &mp3(3)).is_err(), "an MP3 named .wav");
        assert!(probe("wav", b"RIFFsynthetic").is_err());
        assert!(probe("ogg", b"OggS").is_err());
        assert!(probe("wav", &wav(0.0)).is_err(), "no samples");
        let mut junk = mp3(3);
        junk.extend_from_slice(b"not audio at all");
        assert!(probe("mp3", &junk).is_err());
    }
}
