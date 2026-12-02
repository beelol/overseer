//! Which peers may reach the gateway, and which addresses the Mac offers to a phone.

use std::net::Ipv6Addr;

// Range rules and the address list are shared with `agent-link-core`. `host_name` stays here
// because Overseer falls back to "Mac".
pub use agent_link_core::net::{is_allowed, local_addresses, Cidr};
#[allow(unused_imports)]
pub use agent_link_core::net::is_local_range;

/// The Mac's name as people see it, for the phone's "connected to" line.
pub fn host_name() -> String {
    let mut buf = [0u8; 256];
    let rc = unsafe { libc::gethostname(buf.as_mut_ptr() as *mut libc::c_char, buf.len()) };
    if rc != 0 {
        return "Mac".into();
    }
    let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    let name = String::from_utf8_lossy(&buf[..end]).to_string();
    name.trim_end_matches(".local").to_string()
}

#[allow(dead_code)]
pub fn unused(_: Ipv6Addr) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_local_ranges_are_allowed() {
        for ok in ["127.0.0.1", "10.0.2.2", "10.255.1.1", "172.16.0.1", "172.31.255.254", "192.168.1.20", "169.254.10.10", "::1", "fe80::1", "fd12:3456::1", "::ffff:192.168.1.5"] {
            assert!(is_allowed(ok.parse().unwrap(), &[]), "{ok} should be allowed");
        }
        for no in ["8.8.8.8", "172.32.0.1", "172.15.0.1", "192.169.0.1", "100.64.0.1", "1.1.1.1", "2001:4860:4860::8888", "::ffff:8.8.8.8"] {
            assert!(!is_allowed(no.parse().unwrap(), &[]), "{no} should be refused");
        }
        let vpn = [Cidr::parse("100.64.0.0/10").unwrap()];
        assert!(is_allowed("100.64.0.1".parse().unwrap(), &vpn));
        assert!(is_allowed("100.127.255.254".parse().unwrap(), &vpn));
        assert!(!is_allowed("100.128.0.1".parse().unwrap(), &vpn));
        assert!(Cidr::parse("1.2.3.4/33").is_none());
        assert!(Cidr::parse("nope").is_none());
    }

    #[test]
    fn the_mac_offers_at_least_loopback() {
        let addrs = local_addresses();
        assert!(addrs.contains(&"127.0.0.1".to_string()));
        assert!(addrs.iter().all(|a| is_local_range(a.parse().unwrap())));
    }
}
