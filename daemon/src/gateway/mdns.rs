//! Announces the gateway on the local network for as long as the daemon process holds it.
//!
//! On macOS the daemon registers through the system's DNS-SD API (`DNSServiceRegister` in
//! libSystem). mDNSResponder ties the registration to the daemon's connection, so it is
//! withdrawn when the daemon drops it or exits in any way, SIGKILL included, and no child
//! process exists to outlive the daemon. Elsewhere `avahi-publish` runs as a child that the
//! kernel stops when the daemon dies (`PR_SET_PDEATHSIG`).

/// What the network sees: one service instance with its TXT record.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Registration {
    pub name: String,
    pub service: &'static str,
    pub port: u16,
    pub txt: Vec<String>,
}

pub(super) fn registration(instance: Option<&str>, host: &str, port: u16, fingerprint: &str) -> Registration {
    let name = match instance {
        Some(instance) => format!("Overseer {instance} on {host}"),
        None => format!("Overseer on {host}"),
    };
    let service = if instance.is_some() { "_overseer-dev._tcp" } else { "_overseer._tcp" };
    let mut txt = vec![format!("fp={fingerprint}")];
    if let Some(instance) = instance {
        txt.push(format!("inst={instance}"));
    }
    Registration { name, service, port, txt }
}

/// DNS-SD TXT record wire format: each string preceded by its length byte.
fn txt_record(entries: &[String]) -> std::io::Result<Vec<u8>> {
    let mut record = Vec::new();
    for entry in entries {
        let length = u8::try_from(entry.len()).map_err(|_| std::io::Error::other("TXT entry exceeds 255 bytes"))?;
        record.push(length);
        record.extend_from_slice(entry.as_bytes());
    }
    Ok(record)
}

/// A live announcement. Dropping it withdraws the service.
pub(super) struct Advertisement {
    _registration: platform::Handle,
}

impl Advertisement {
    pub fn register(plan: &Registration) -> std::io::Result<Self> {
        platform::register(plan).map(|registration| Advertisement { _registration: registration })
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{txt_record, Registration};
    use std::ffi::{c_char, c_void, CString};

    type DnsServiceRef = *mut c_void;
    extern "C" {
        // <dns_sd.h>, exported by libSystem. A null callback is documented as allowed.
        fn DNSServiceRegister(
            sd_ref: *mut DnsServiceRef,
            flags: u32,
            interface_index: u32,
            name: *const c_char,
            regtype: *const c_char,
            domain: *const c_char,
            host: *const c_char,
            port: u16,
            txt_len: u16,
            txt_record: *const c_void,
            callback: *const c_void,
            context: *mut c_void,
        ) -> i32;
        fn DNSServiceRefDeallocate(sd_ref: DnsServiceRef);
    }

    pub struct Handle(DnsServiceRef);
    // The reference is only used again by Drop, which takes it by value.
    unsafe impl Send for Handle {}
    unsafe impl Sync for Handle {}

    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe { DNSServiceRefDeallocate(self.0) }
        }
    }

    pub fn register(plan: &Registration) -> std::io::Result<Handle> {
        let text = |s: &str| CString::new(s).map_err(std::io::Error::other);
        let name = text(&plan.name)?;
        let service = text(plan.service)?;
        let domain = text("local")?;
        let txt = txt_record(&plan.txt)?;
        let txt_len = u16::try_from(txt.len()).map_err(std::io::Error::other)?;
        let mut sd_ref: DnsServiceRef = std::ptr::null_mut();
        let error = unsafe {
            DNSServiceRegister(
                &mut sd_ref,
                0,
                0,
                name.as_ptr(),
                service.as_ptr(),
                domain.as_ptr(),
                std::ptr::null(),
                plan.port.to_be(),
                txt_len,
                txt.as_ptr().cast(),
                std::ptr::null(),
                std::ptr::null_mut(),
            )
        };
        if error != 0 || sd_ref.is_null() {
            return Err(std::io::Error::other(format!("DNSServiceRegister failed ({error})")));
        }
        Ok(Handle(sd_ref))
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::Registration;
    use std::os::unix::process::CommandExt;

    pub struct Handle(std::process::Child);

    impl Drop for Handle {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    pub fn register(plan: &Registration) -> std::io::Result<Handle> {
        let mut cmd = std::process::Command::new("avahi-publish");
        cmd.args(["-s", &plan.name, plan.service, &plan.port.to_string()]).args(&plan.txt);
        cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
        let parent = std::process::id() as libc::pid_t;
        unsafe {
            cmd.pre_exec(move || {
                #[cfg(target_os = "linux")]
                if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) != 0 {
                    return Err(std::io::Error::last_os_error());
                }
                // The daemon may have died before the signal was armed.
                if libc::getppid() != parent {
                    return Err(std::io::Error::other("daemon exited"));
                }
                Ok(())
            });
        }
        cmd.spawn().map(Handle)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mdns_standard_registration_names_the_host_and_carries_the_fingerprint() {
        assert_eq!(
            registration(None, "test-host", 43111, "abcdef0123456789"),
            Registration {
                name: "Overseer on test-host".into(),
                service: "_overseer._tcp",
                port: 43111,
                txt: vec!["fp=abcdef0123456789".into()],
            }
        );
    }

    #[test]
    fn mdns_dev_registration_never_uses_standard_service_and_names_exact_instance() {
        let plan = registration(Some("dev-a"), "test-host", 43112, "abcdef0123456789");
        assert_eq!(plan.service, "_overseer-dev._tcp");
        assert_eq!(plan.name, "Overseer dev-a on test-host");
        assert_eq!(plan.txt, ["fp=abcdef0123456789", "inst=dev-a"]);
    }

    #[test]
    fn mdns_txt_record_uses_length_prefixed_strings() {
        assert_eq!(txt_record(&["fp=ab".into(), "inst=x".into()]).unwrap(), b"\x05fp=ab\x06inst=x");
        assert!(txt_record(&["x".repeat(256)]).is_err());
    }
}
