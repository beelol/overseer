//! A voice preview (AC-218): one line in the chosen voice, made in memory and played through the
//! Mac's default output. It opens no microphone and writes no file (AC-173); the listener's own
//! voice-processing unit is not involved, so a preview works while Voice Mode is off.

/// Plays 16 kHz mono samples on the default output and returns when they have played.
#[cfg(target_os = "macos")]
pub fn play(samples: Vec<f32>) -> anyhow::Result<()> {
    mac::play(samples)
}

#[cfg(not(target_os = "macos"))]
pub fn play(_samples: Vec<f32>) -> anyhow::Result<()> {
    anyhow::bail!("previews play on macOS only")
}

#[cfg(target_os = "macos")]
mod mac {
    #![allow(non_snake_case, non_upper_case_globals)]
    use anyhow::{bail, Result};
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    type OSStatus = i32;
    type AudioUnit = *mut c_void;

    #[repr(C)]
    struct AudioComponentDescription {
        componentType: u32,
        componentSubType: u32,
        componentManufacturer: u32,
        componentFlags: u32,
        componentFlagsMask: u32,
    }

    #[repr(C)]
    struct AudioStreamBasicDescription {
        mSampleRate: f64,
        mFormatID: u32,
        mFormatFlags: u32,
        mBytesPerPacket: u32,
        mFramesPerPacket: u32,
        mBytesPerFrame: u32,
        mChannelsPerFrame: u32,
        mBitsPerChannel: u32,
        mReserved: u32,
    }

    #[repr(C)]
    struct AudioBuffer {
        mNumberChannels: u32,
        mDataByteSize: u32,
        mData: *mut c_void,
    }

    #[repr(C)]
    struct AudioBufferList {
        mNumberBuffers: u32,
        mBuffers: [AudioBuffer; 1],
    }

    type RenderProc =
        extern "C" fn(*mut c_void, *mut u32, *const c_void, u32, u32, *mut AudioBufferList) -> OSStatus;

    #[repr(C)]
    struct AURenderCallbackStruct {
        inputProc: RenderProc,
        inputProcRefCon: *mut c_void,
    }

    #[link(name = "AudioToolbox", kind = "framework")]
    extern "C" {
        fn AudioComponentFindNext(inComponent: *mut c_void, inDesc: *const AudioComponentDescription) -> *mut c_void;
        fn AudioComponentInstanceNew(inComponent: *mut c_void, outInstance: *mut AudioUnit) -> OSStatus;
        fn AudioComponentInstanceDispose(inInstance: AudioUnit) -> OSStatus;
        fn AudioUnitSetProperty(inUnit: AudioUnit, inID: u32, inScope: u32, inElement: u32, inData: *const c_void, inDataSize: u32) -> OSStatus;
        fn AudioUnitInitialize(inUnit: AudioUnit) -> OSStatus;
        fn AudioOutputUnitStart(ci: AudioUnit) -> OSStatus;
        fn AudioOutputUnitStop(ci: AudioUnit) -> OSStatus;
    }

    const kAudioUnitType_Output: u32 = u32::from_be_bytes(*b"auou");
    const kAudioUnitSubType_DefaultOutput: u32 = u32::from_be_bytes(*b"def ");
    const kAudioUnitManufacturer_Apple: u32 = u32::from_be_bytes(*b"appl");
    const kAudioFormatLinearPCM: u32 = u32::from_be_bytes(*b"lpcm");
    const kAudioUnitProperty_StreamFormat: u32 = 8;
    const kAudioUnitProperty_SetRenderCallback: u32 = 23;
    const kAudioUnitScope_Input: u32 = 1;

    struct Ctx {
        samples: Vec<f32>,
        at: Arc<AtomicUsize>,
    }

    extern "C" fn render(refcon: *mut c_void, _f: *mut u32, _t: *const c_void, _b: u32, frames: u32, data: *mut AudioBufferList) -> OSStatus {
        let ctx = unsafe { &*(refcon as *const Ctx) };
        let list = unsafe { &mut *data };
        let out = unsafe { std::slice::from_raw_parts_mut(list.mBuffers[0].mData as *mut f32, frames as usize) };
        let start = ctx.at.load(Ordering::Relaxed);
        for (i, s) in out.iter_mut().enumerate() {
            *s = ctx.samples.get(start + i).copied().unwrap_or(0.0);
        }
        ctx.at.store(start + frames as usize, Ordering::Relaxed);
        0
    }

    fn check(status: OSStatus, what: &str) -> Result<()> {
        if status != 0 {
            bail!("{what} failed (OSStatus {status})");
        }
        Ok(())
    }

    pub fn play(samples: Vec<f32>) -> Result<()> {
        let total = samples.len();
        let at = Arc::new(AtomicUsize::new(0));
        let ctx = Box::into_raw(Box::new(Ctx { samples, at: at.clone() }));
        unsafe {
            let desc = AudioComponentDescription {
                componentType: kAudioUnitType_Output,
                componentSubType: kAudioUnitSubType_DefaultOutput,
                componentManufacturer: kAudioUnitManufacturer_Apple,
                componentFlags: 0,
                componentFlagsMask: 0,
            };
            let comp = AudioComponentFindNext(std::ptr::null_mut(), &desc);
            if comp.is_null() {
                drop(Box::from_raw(ctx));
                bail!("macOS has no default output");
            }
            let mut unit: AudioUnit = std::ptr::null_mut();
            check(AudioComponentInstanceNew(comp, &mut unit), "opening the output")?;
            let fmt = AudioStreamBasicDescription {
                mSampleRate: crate::pcm::RATE as f64,
                mFormatID: kAudioFormatLinearPCM,
                mFormatFlags: 1 | 8, // float, packed
                mBytesPerPacket: 4,
                mFramesPerPacket: 1,
                mBytesPerFrame: 4,
                mChannelsPerFrame: 1,
                mBitsPerChannel: 32,
                mReserved: 0,
            };
            let cb = AURenderCallbackStruct { inputProc: render, inputProcRefCon: ctx as *mut c_void };
            let result = check(
                AudioUnitSetProperty(unit, kAudioUnitProperty_StreamFormat, kAudioUnitScope_Input, 0, &fmt as *const _ as *const c_void, std::mem::size_of::<AudioStreamBasicDescription>() as u32),
                "setting the output's format",
            )
            .and_then(|_| check(AudioUnitSetProperty(unit, kAudioUnitProperty_SetRenderCallback, kAudioUnitScope_Input, 0, &cb as *const _ as *const c_void, std::mem::size_of::<AURenderCallbackStruct>() as u32), "feeding the output"))
            .and_then(|_| check(AudioUnitInitialize(unit), "starting the output"))
            .and_then(|_| check(AudioOutputUnitStart(unit), "playing"));
            if result.is_ok() {
                // Plays at 16 kHz: wait for the samples, plus a little for the device's buffer.
                let limit = std::time::Instant::now() + std::time::Duration::from_millis(total as u64 / 16 + 2000);
                while at.load(Ordering::Relaxed) < total && std::time::Instant::now() < limit {
                    std::thread::sleep(std::time::Duration::from_millis(20));
                }
                std::thread::sleep(std::time::Duration::from_millis(150));
                AudioOutputUnitStop(unit);
            }
            AudioComponentInstanceDispose(unit);
            drop(Box::from_raw(ctx));
            result
        }
    }
}
