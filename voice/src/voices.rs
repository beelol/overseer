//! The voices Overseer can speak in, and which one it picks by itself (AC-218).
//!
//! macOS reports each installed voice with typed fields (AVFoundation's `AVSpeechSynthesisVoice`):
//! its identifier, language, quality (default, enhanced or premium) and traits (a novelty voice
//! such as Bubbles, or the owner's own Personal Voice). The name the speech synthesizer speaks it
//! by comes from AppKit's `NSSpeechSynthesizer` for the same identifier. Overseer picks the best
//! voice in the Mac's language: Premium, then Enhanced (macOS's on-device neural voices), then the
//! rest, and never a novelty voice or the owner's Personal Voice. Nothing here plays or records.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Quality {
    Default,
    Enhanced,
    Premium,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Voice {
    /// The name the speech synthesizer (and `say -v`) knows it by: "Ava (Premium)", "Samantha".
    pub name: String,
    pub identifier: String,
    /// BCP 47: "en-US".
    pub language: String,
    pub quality: Quality,
    /// A novelty voice (Bubbles, Bad News, Zarvox): never picked by itself.
    #[serde(default)]
    pub novelty: bool,
    /// The owner's own Personal Voice: never picked by itself.
    #[serde(default)]
    pub personal: bool,
}

fn language_of(tag: &str) -> &str {
    tag.split(['-', '_']).next().unwrap_or(tag)
}

/// The voice Overseer speaks in when the owner has not chosen one (AC-218): of the voices in the
/// Mac's language (`locale`, "en-US" or "en_US"), the highest quality; at equal quality the Mac's
/// own region first, then the language's other regions, then by name. Novelty voices and the
/// owner's Personal Voice are never picked. `None` when no voice in that language is installed
/// (the system's default voice then speaks).
pub fn best<'a>(voices: &'a [Voice], locale: &str) -> Option<&'a Voice> {
    let locale = locale.replace('_', "-");
    let lang = language_of(&locale).to_ascii_lowercase();
    voices
        .iter()
        .filter(|v| !v.novelty && !v.personal && !v.name.is_empty())
        .filter(|v| language_of(&v.language).eq_ignore_ascii_case(&lang))
        .max_by(|a, b| {
            let region = |v: &Voice| v.language.replace('_', "-").eq_ignore_ascii_case(&locale);
            a.quality
                .cmp(&b.quality)
                .then(region(a).cmp(&region(b)))
                // By name, A before Z: the reverse order wins in max_by.
                .then(b.name.cmp(&a.name))
        })
}

/// The installed voices. Tests and the simulated voice read a list from
/// `OVERSEER_LISTENER_TEST_VOICES` (a JSON file) instead, so they never depend on the machine.
pub fn installed() -> anyhow::Result<Vec<Voice>> {
    if let Some(path) = std::env::var_os("OVERSEER_LISTENER_TEST_VOICES") {
        return Ok(serde_json::from_slice(&std::fs::read(path)?)?);
    }
    mac::installed()
}

/// The Mac's locale ("en_US"); tests set `OVERSEER_LISTENER_TEST_LOCALE`.
pub fn locale() -> String {
    if let Ok(l) = std::env::var("OVERSEER_LISTENER_TEST_LOCALE") {
        return l;
    }
    mac::locale().unwrap_or_else(|| "en_US".into())
}

/// The voice to speak in: the owner's choice when it is installed, else the best one.
pub fn pick(chosen: Option<&str>) -> Option<String> {
    let voices = installed().unwrap_or_default();
    if let Some(name) = chosen.filter(|n| !n.is_empty()) {
        if voices.is_empty() || voices.iter().any(|v| v.name == name) {
            return Some(name.to_string());
        }
    }
    best(&voices, &locale()).map(|v| v.name.clone())
}

#[cfg(not(target_os = "macos"))]
mod mac {
    pub fn installed() -> anyhow::Result<Vec<super::Voice>> {
        anyhow::bail!("voices are listed on macOS only")
    }
    pub fn locale() -> Option<String> {
        None
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use super::{Quality, Voice};
    use std::ffi::{c_char, c_void, CStr};

    type Id = *mut c_void;
    type Sel = *mut c_void;

    #[link(name = "objc")]
    extern "C" {
        fn objc_getClass(name: *const c_char) -> Id;
        fn sel_registerName(name: *const c_char) -> Sel;
        fn objc_msgSend();
        fn objc_autoreleasePoolPush() -> *mut c_void;
        fn objc_autoreleasePoolPop(pool: *mut c_void);
    }
    #[link(name = "AVFoundation", kind = "framework")]
    extern "C" {
        // Read once so the framework is linked (its classes are found by name at run time).
        static AVSpeechUtteranceDefaultSpeechRate: f32;
    }
    #[link(name = "AppKit", kind = "framework")]
    extern "C" {
        static NSVoiceName: Id;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFLocaleCopyCurrent() -> *const c_void;
        fn CFLocaleGetIdentifier(locale: *const c_void) -> *const c_void;
        fn CFStringGetCString(s: *const c_void, buf: *mut u8, size: isize, encoding: u32) -> u8;
        fn CFRelease(v: *const c_void);
    }

    fn sel(name: &CStr) -> Sel {
        unsafe { sel_registerName(name.as_ptr()) }
    }

    unsafe fn send_id(obj: Id, s: Sel) -> Id {
        let f: unsafe extern "C" fn(Id, Sel) -> Id = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        f(obj, s)
    }

    unsafe fn send_id_id(obj: Id, s: Sel, arg: Id) -> Id {
        let f: unsafe extern "C" fn(Id, Sel, Id) -> Id = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        f(obj, s, arg)
    }

    unsafe fn send_usize(obj: Id, s: Sel) -> usize {
        let f: unsafe extern "C" fn(Id, Sel) -> usize = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        f(obj, s)
    }

    unsafe fn send_index(obj: Id, s: Sel, i: usize) -> Id {
        let f: unsafe extern "C" fn(Id, Sel, usize) -> Id = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        f(obj, s, i)
    }

    unsafe fn responds(obj: Id, s: Sel) -> bool {
        let f: unsafe extern "C" fn(Id, Sel, Sel) -> i8 = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        f(obj, sel(c"respondsToSelector:"), s) != 0
    }

    unsafe fn text(s: Id) -> String {
        if s.is_null() {
            return String::new();
        }
        let p = send_id(s, sel(c"UTF8String")) as *const c_char;
        if p.is_null() {
            String::new()
        } else {
            CStr::from_ptr(p).to_string_lossy().into_owned()
        }
    }

    pub fn installed() -> anyhow::Result<Vec<Voice>> {
        unsafe {
            let _ = std::ptr::read_volatile(&raw const AVSpeechUtteranceDefaultSpeechRate);
            let pool = objc_autoreleasePoolPush();
            let av = objc_getClass(c"AVSpeechSynthesisVoice".as_ptr());
            let ns = objc_getClass(c"NSSpeechSynthesizer".as_ptr());
            if av.is_null() || ns.is_null() {
                objc_autoreleasePoolPop(pool);
                anyhow::bail!("macOS's speech voices cannot be listed");
            }
            let list = send_id(av, sel(c"speechVoices"));
            let n = if list.is_null() { 0 } else { send_usize(list, sel(c"count")) };
            let traits_sel = sel(c"voiceTraits");
            let mut out = Vec::with_capacity(n);
            for i in 0..n {
                let v = send_index(list, sel(c"objectAtIndex:"), i);
                let identifier_ns = send_id(v, sel(c"identifier"));
                let identifier = text(identifier_ns);
                let language = text(send_id(v, sel(c"language")));
                let quality = match send_usize(v, sel(c"quality")) {
                    3 => Quality::Premium,
                    2 => Quality::Enhanced,
                    _ => Quality::Default,
                };
                let traits = if responds(v, traits_sel) { send_usize(v, traits_sel) } else { 0 };
                // The speech synthesizer's name for it; a voice it does not know is left out.
                let attrs = send_id_id(ns, sel(c"attributesForVoice:"), identifier_ns);
                let name = if attrs.is_null() {
                    String::new()
                } else {
                    text(send_id_id(attrs, sel(c"objectForKey:"), NSVoiceName))
                };
                if name.is_empty() {
                    continue;
                }
                out.push(Voice {
                    name,
                    identifier,
                    language,
                    quality,
                    novelty: traits & 1 != 0,
                    personal: traits & 2 != 0,
                });
            }
            objc_autoreleasePoolPop(pool);
            Ok(out)
        }
    }

    pub fn locale() -> Option<String> {
        unsafe {
            let l = CFLocaleCopyCurrent();
            if l.is_null() {
                return None;
            }
            let id = CFLocaleGetIdentifier(l);
            let mut buf = [0u8; 64];
            let ok = !id.is_null() && CFStringGetCString(id, buf.as_mut_ptr(), 64, 0x0800_0100) != 0;
            CFRelease(l);
            ok.then(|| {
                let end = buf.iter().position(|&b| b == 0).unwrap_or(0);
                String::from_utf8_lossy(&buf[..end]).into_owned()
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(name: &str, language: &str, quality: Quality) -> Voice {
        Voice {
            name: name.into(),
            identifier: format!("com.example.{name}"),
            language: language.into(),
            quality,
            novelty: false,
            personal: false,
        }
    }

    /// A Mac as the owner's might have it: compact voices, an Enhanced and a Premium voice in other
    /// regions, novelty voices, a Personal Voice and voices in other languages.
    fn fixture() -> Vec<Voice> {
        let mut list = vec![
            v("Samantha", "en-US", Quality::Default),
            v("Daniel", "en-GB", Quality::Default),
            v("Eddy (English (US))", "en-US", Quality::Default),
            v("Zoe (Enhanced)", "en-US", Quality::Enhanced),
            v("Jamie (Premium)", "en-GB", Quality::Premium),
            v("Amélie (Premium)", "fr-CA", Quality::Premium),
            v("Anna (Premium)", "de-DE", Quality::Premium),
        ];
        let mut bubbles = v("Bubbles", "en-US", Quality::Premium);
        bubbles.novelty = true;
        let mut mine = v("Owner's Voice", "en-US", Quality::Premium);
        mine.personal = true;
        list.extend([bubbles, mine]);
        list
    }

    #[test]
    fn the_best_voice_is_the_highest_quality_in_the_mac_s_language() {
        let list = fixture();
        // Premium beats Enhanced even in another region of the same language.
        assert_eq!(best(&list, "en_US").unwrap().name, "Jamie (Premium)");
        // With no Premium voice, Enhanced; never the novelty or Personal Voice.
        let no_premium: Vec<Voice> = list.iter().filter(|x| x.name != "Jamie (Premium)").cloned().collect();
        assert_eq!(best(&no_premium, "en-US").unwrap().name, "Zoe (Enhanced)");
        // At equal quality the Mac's own region first, then by name.
        let compact: Vec<Voice> = list.iter().filter(|x| x.quality == Quality::Default).cloned().collect();
        assert_eq!(best(&compact, "en_GB").unwrap().name, "Daniel");
        assert_eq!(best(&compact, "en_US").unwrap().name, "Eddy (English (US))");
        // Another language's Premium voice for a French or German Mac.
        assert_eq!(best(&list, "fr_FR").unwrap().name, "Amélie (Premium)");
        assert_eq!(best(&list, "de_DE").unwrap().name, "Anna (Premium)");
        // No voice in the Mac's language: none picked, the system default speaks.
        assert!(best(&list, "ja_JP").is_none());
        // Only novelty voices: none picked.
        let novelty: Vec<Voice> = list.iter().filter(|x| x.novelty || x.personal).cloned().collect();
        assert!(best(&novelty, "en_US").is_none());
    }

    #[test]
    fn the_list_is_typed_json() {
        let text = serde_json::to_string(&fixture()[3]).unwrap();
        assert_eq!(
            text,
            r#"{"name":"Zoe (Enhanced)","identifier":"com.example.Zoe (Enhanced)","language":"en-US","quality":"enhanced","novelty":false,"personal":false}"#
        );
    }

    /// The real list, read through AVFoundation and AppKit: every voice has a name the speech
    /// synthesizer knows and a quality. Nothing is played.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_mac_s_voices_can_be_listed() {
        let list = mac::installed().unwrap();
        assert!(!list.is_empty(), "macOS lists no voices");
        assert!(list.iter().all(|v| !v.name.is_empty() && !v.language.is_empty()));
        assert!(mac::locale().is_some_and(|l| !l.is_empty()));
    }
}
