//! The microphone and the speakers, through macOS's voice-processing I/O unit (AC-162, AC-163).
//!
//! One audio unit does both: it records the microphone at 16 kHz and plays Overseer's voice, and
//! because it knows what it plays it cancels that from what it records (echo cancellation). With
//! `voice_processing` off the same unit runs with its processing bypassed.
//!
//! Recorded audio stays in memory: it is handed to the listener's loop 10 ms at a time and never
//! written anywhere. Other apps' audio keeps its volume while Overseer listens (AC-223). macOS asks the owner once for the microphone; the prompt names the app the
//! listener runs in (`Overseer Listener.app`).

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

/// Keeps the audio unit alive.
pub struct Device {
    #[allow(dead_code)]
    inner: *mut std::ffi::c_void,
}
unsafe impl Send for Device {}

pub type Output = Arc<Mutex<VecDeque<f32>>>;

/// How much macOS's voice-processing unit lowers other apps' audio (AC-223): its "other audio
/// ducking" (`kAUVoiceIOProperty_OtherAudioDuckingConfiguration`, macOS 14 and later). macOS has
/// no setting for none: the least is advanced ducking (other audio is lowered only while someone
/// is speaking) at the minimum level. Unset, macOS lowers other audio by its default amount for
/// as long as the unit runs, which made a video quieter as soon as Voice Mode was on (the owner's
/// check).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ducking {
    pub advanced: bool,
    pub level: DuckLevel,
}

/// `AUVoiceIOOtherAudioDuckingLevel`'s values, without the default (which ducks for a call).
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DuckLevel {
    Min = 10,
    Mid = 20,
    Max = 30,
}

/// The ducking for this moment: while listening, the least macOS offers; while Overseer speaks,
/// other audio is lowered (to the medium level, at once) only when the owner's setting "Lower other
/// audio while Overseer speaks" asks for it (off by default).
pub fn ducking(speaking: bool, lower_others: bool) -> Ducking {
    if speaking && lower_others {
        Ducking {
            advanced: false,
            level: DuckLevel::Mid,
        }
    } else {
        Ducking {
            advanced: true,
            level: DuckLevel::Min,
        }
    }
}

/// `kAUVoiceIOProperty_OtherAudioDuckingConfiguration`, in the global scope of element 0.
pub const DUCKING_PROPERTY: u32 = 2108;

/// `AUVoiceIOOtherAudioDuckingConfiguration` as macOS lays it out: a `Boolean` and a `UInt32`.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DuckingConfiguration {
    pub enable_advanced_ducking: u8,
    pub ducking_level: u32,
}

impl Ducking {
    pub fn configuration(&self) -> DuckingConfiguration {
        DuckingConfiguration {
            enable_advanced_ducking: self.advanced as u8,
            ducking_level: self.level as u32,
        }
    }
}

/// Sets `d` on an audio unit through `set` (`AudioUnitSetProperty`'s arguments after the unit:
/// property, scope, element, data, size); returns its status.
pub fn apply_ducking(
    d: Ducking,
    set: &mut dyn FnMut(u32, u32, u32, *const std::ffi::c_void, u32) -> i32,
) -> i32 {
    let c = d.configuration();
    set(
        DUCKING_PROPERTY,
        0,
        0,
        &c as *const DuckingConfiguration as *const std::ffi::c_void,
        std::mem::size_of::<DuckingConfiguration>() as u32,
    )
}

impl Device {
    /// Changes how much other audio is lowered (AC-223).
    pub fn set_ducking(&self, d: Ducking) -> anyhow::Result<()> {
        #[cfg(target_os = "macos")]
        return mac::set_ducking(self.inner, d);
        #[cfg(not(target_os = "macos"))]
        {
            let _ = d;
            Ok(())
        }
    }

    /// Closes the microphone (and the speakers) while another app records; `resume` opens it
    /// again (AC-173).
    pub fn pause(&self) {
        #[cfg(target_os = "macos")]
        mac::stop(self.inner);
    }
    pub fn resume(&self) {
        #[cfg(target_os = "macos")]
        mac::start(self.inner);
    }
}

#[cfg(not(target_os = "macos"))]
pub fn open<F: FnMut(Vec<f32>) + Send + 'static>(
    _voice_processing: bool,
    _ducking: Ducking,
    _on_audio: F,
) -> anyhow::Result<(Device, Output)> {
    anyhow::bail!("the microphone is available on macOS only")
}

#[cfg(target_os = "macos")]
pub use mac::open;

#[cfg(target_os = "macos")]
mod mac {
    #![allow(non_snake_case, non_upper_case_globals)]
    use super::{Device, Ducking, Output};
    use anyhow::{bail, Result};
    use std::ffi::c_void;
    use std::sync::{Arc, Mutex};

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

    type RenderProc = extern "C" fn(
        *mut c_void,
        *mut u32,
        *const c_void,
        u32,
        u32,
        *mut AudioBufferList,
    ) -> OSStatus;

    #[repr(C)]
    struct AURenderCallbackStruct {
        inputProc: RenderProc,
        inputProcRefCon: *mut c_void,
    }

    #[link(name = "AudioToolbox", kind = "framework")]
    extern "C" {
        fn AudioComponentFindNext(
            inComponent: *mut c_void,
            inDesc: *const AudioComponentDescription,
        ) -> *mut c_void;
        fn AudioComponentInstanceNew(
            inComponent: *mut c_void,
            outInstance: *mut AudioUnit,
        ) -> OSStatus;
        fn AudioUnitSetProperty(
            inUnit: AudioUnit,
            inID: u32,
            inScope: u32,
            inElement: u32,
            inData: *const c_void,
            inDataSize: u32,
        ) -> OSStatus;
        fn AudioUnitInitialize(inUnit: AudioUnit) -> OSStatus;
        fn AudioOutputUnitStart(ci: AudioUnit) -> OSStatus;
        fn AudioOutputUnitStop(ci: AudioUnit) -> OSStatus;
        fn AudioUnitRender(
            inUnit: AudioUnit,
            ioActionFlags: *mut u32,
            inTimeStamp: *const c_void,
            inOutputBusNumber: u32,
            inNumberFrames: u32,
            ioData: *mut AudioBufferList,
        ) -> OSStatus;
    }

    const kAudioUnitType_Output: u32 = u32::from_be_bytes(*b"auou");
    const kAudioUnitSubType_VoiceProcessingIO: u32 = u32::from_be_bytes(*b"vpio");
    const kAudioUnitManufacturer_Apple: u32 = u32::from_be_bytes(*b"appl");
    const kAudioFormatLinearPCM: u32 = u32::from_be_bytes(*b"lpcm");
    const kAudioFormatFlagIsFloat: u32 = 1;
    const kAudioFormatFlagIsPacked: u32 = 8;
    const kAudioOutputUnitProperty_EnableIO: u32 = 2003;
    const kAudioOutputUnitProperty_SetInputCallback: u32 = 2005;
    const kAudioUnitProperty_StreamFormat: u32 = 8;
    const kAudioUnitProperty_SetRenderCallback: u32 = 23;
    const kAUVoiceIOProperty_BypassVoiceProcessing: u32 = 2100;
    const kAudioUnitScope_Global: u32 = 0;
    const kAudioUnitScope_Input: u32 = 1;
    const kAudioUnitScope_Output: u32 = 2;
    const INPUT_BUS: u32 = 1;
    const OUTPUT_BUS: u32 = 0;

    struct Ctx {
        unit: AudioUnit,
        on_audio: Box<dyn FnMut(Vec<f32>) + Send>,
        output: Output,
        buf: Vec<f32>,
    }

    extern "C" fn recorded(
        refcon: *mut c_void,
        flags: *mut u32,
        ts: *const c_void,
        _bus: u32,
        frames: u32,
        _data: *mut AudioBufferList,
    ) -> OSStatus {
        let ctx = unsafe { &mut *(refcon as *mut Ctx) };
        if ctx.buf.len() < frames as usize {
            ctx.buf.resize(frames as usize, 0.0);
        }
        let mut list = AudioBufferList {
            mNumberBuffers: 1,
            mBuffers: [AudioBuffer {
                mNumberChannels: 1,
                mDataByteSize: frames * 4,
                mData: ctx.buf.as_mut_ptr() as *mut c_void,
            }],
        };
        let status = unsafe { AudioUnitRender(ctx.unit, flags, ts, INPUT_BUS, frames, &mut list) };
        if status == 0 {
            (ctx.on_audio)(ctx.buf[..frames as usize].to_vec());
        }
        status
    }

    extern "C" fn play(
        refcon: *mut c_void,
        _flags: *mut u32,
        _ts: *const c_void,
        _bus: u32,
        frames: u32,
        data: *mut AudioBufferList,
    ) -> OSStatus {
        let ctx = unsafe { &mut *(refcon as *mut Ctx) };
        let list = unsafe { &mut *data };
        let out = unsafe {
            std::slice::from_raw_parts_mut(list.mBuffers[0].mData as *mut f32, frames as usize)
        };
        let mut q = match ctx.output.try_lock() {
            Ok(q) => q,
            Err(_) => {
                out.fill(0.0);
                return 0;
            }
        };
        for s in out.iter_mut() {
            *s = q.pop_front().unwrap_or(0.0);
        }
        0
    }

    pub fn set_ducking(unit: *mut c_void, d: Ducking) -> Result<()> {
        let status = super::apply_ducking(d, &mut |id, scope, element, data, size| unsafe {
            AudioUnitSetProperty(unit, id, scope, element, data, size)
        });
        check(status, "setting how much other audio is lowered")
    }

    pub fn stop(unit: *mut c_void) {
        unsafe { AudioOutputUnitStop(unit) };
    }

    pub fn start(unit: *mut c_void) {
        unsafe { AudioOutputUnitStart(unit) };
    }

    fn check(status: OSStatus, what: &str) -> Result<()> {
        if status != 0 {
            bail!("{what} failed (OSStatus {status})");
        }
        Ok(())
    }

    pub fn open<F: FnMut(Vec<f32>) + Send + 'static>(
        voice_processing: bool,
        ducking: Ducking,
        on_audio: F,
    ) -> Result<(Device, Output)> {
        unsafe {
            let desc = AudioComponentDescription {
                componentType: kAudioUnitType_Output,
                componentSubType: kAudioUnitSubType_VoiceProcessingIO,
                componentManufacturer: kAudioUnitManufacturer_Apple,
                componentFlags: 0,
                componentFlagsMask: 0,
            };
            let comp = AudioComponentFindNext(std::ptr::null_mut(), &desc);
            if comp.is_null() {
                bail!("macOS has no voice-processing audio unit");
            }
            let mut unit: AudioUnit = std::ptr::null_mut();
            check(
                AudioComponentInstanceNew(comp, &mut unit),
                "opening the audio unit",
            )?;
            let one: u32 = 1;
            check(
                AudioUnitSetProperty(
                    unit,
                    kAudioOutputUnitProperty_EnableIO,
                    kAudioUnitScope_Input,
                    INPUT_BUS,
                    &one as *const u32 as *const c_void,
                    4,
                ),
                "turning the microphone on",
            )?;
            check(
                AudioUnitSetProperty(
                    unit,
                    kAudioOutputUnitProperty_EnableIO,
                    kAudioUnitScope_Output,
                    OUTPUT_BUS,
                    &one as *const u32 as *const c_void,
                    4,
                ),
                "turning the speakers on",
            )?;
            let bypass: u32 = if voice_processing { 0 } else { 1 };
            let _ = AudioUnitSetProperty(
                unit,
                kAUVoiceIOProperty_BypassVoiceProcessing,
                kAudioUnitScope_Global,
                INPUT_BUS,
                &bypass as *const u32 as *const c_void,
                4,
            );
            // Other apps' audio keeps its volume while listening (AC-223); before macOS 14 the
            // property does not exist and the unit ducks as it always did.
            let _ = set_ducking(unit, ducking);
            let fmt = AudioStreamBasicDescription {
                mSampleRate: crate::pcm::RATE as f64,
                mFormatID: kAudioFormatLinearPCM,
                mFormatFlags: kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked,
                mBytesPerPacket: 4,
                mFramesPerPacket: 1,
                mBytesPerFrame: 4,
                mChannelsPerFrame: 1,
                mBitsPerChannel: 32,
                mReserved: 0,
            };
            let size = std::mem::size_of::<AudioStreamBasicDescription>() as u32;
            check(
                AudioUnitSetProperty(
                    unit,
                    kAudioUnitProperty_StreamFormat,
                    kAudioUnitScope_Output,
                    INPUT_BUS,
                    &fmt as *const _ as *const c_void,
                    size,
                ),
                "setting the microphone's format",
            )?;
            check(
                AudioUnitSetProperty(
                    unit,
                    kAudioUnitProperty_StreamFormat,
                    kAudioUnitScope_Input,
                    OUTPUT_BUS,
                    &fmt as *const _ as *const c_void,
                    size,
                ),
                "setting the speakers' format",
            )?;
            let output: Output = Arc::new(Mutex::new(Default::default()));
            let ctx = Box::into_raw(Box::new(Ctx {
                unit,
                on_audio: Box::new(on_audio),
                output: output.clone(),
                buf: vec![0.0; 4096],
            }));
            let rec = AURenderCallbackStruct {
                inputProc: recorded,
                inputProcRefCon: ctx as *mut c_void,
            };
            check(
                AudioUnitSetProperty(
                    unit,
                    kAudioOutputUnitProperty_SetInputCallback,
                    kAudioUnitScope_Global,
                    INPUT_BUS,
                    &rec as *const _ as *const c_void,
                    std::mem::size_of::<AURenderCallbackStruct>() as u32,
                ),
                "listening to the microphone",
            )?;
            let ply = AURenderCallbackStruct {
                inputProc: play,
                inputProcRefCon: ctx as *mut c_void,
            };
            check(
                AudioUnitSetProperty(
                    unit,
                    kAudioUnitProperty_SetRenderCallback,
                    kAudioUnitScope_Input,
                    OUTPUT_BUS,
                    &ply as *const _ as *const c_void,
                    std::mem::size_of::<AURenderCallbackStruct>() as u32,
                ),
                "feeding the speakers",
            )?;
            check(AudioUnitInitialize(unit), "starting the audio unit")?;
            check(AudioOutputUnitStart(unit), "starting the microphone")?;
            Ok((Device { inner: unit }, output))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// AC-223: the unit is configured with the ducking the moment and the setting ask for.
    #[test]
    fn the_unit_is_set_to_the_ducking_the_setting_asks_for() {
        assert_eq!(std::mem::size_of::<DuckingConfiguration>(), 8, "Boolean, padding, UInt32");
        let mut seen: Vec<(u32, u32, u32, u32, DuckingConfiguration)> = Vec::new();
        for (speaking, lower) in [(false, false), (true, false), (false, true), (true, true)] {
            let status = apply_ducking(ducking(speaking, lower), &mut |id, scope, element, data, size| {
                let c = unsafe { *(data as *const DuckingConfiguration) };
                seen.push((id, scope, element, size, c));
                0
            });
            assert_eq!(status, 0);
        }
        let least = DuckingConfiguration { enable_advanced_ducking: 1, ducking_level: 10 };
        let lowered = DuckingConfiguration { enable_advanced_ducking: 0, ducking_level: 20 };
        assert_eq!(
            seen,
            vec![
                (2108, 0, 0, 8, least),   // listening
                (2108, 0, 0, 8, least),   // speaking, setting off: other audio keeps its volume
                (2108, 0, 0, 8, least),   // listening, setting on
                (2108, 0, 0, 8, lowered), // speaking, setting on
            ]
        );
    }
}
