//! The word lists the OpenCode and Gemini bridges still read their errors by. Codex and Claude
//! Code are classified by their typed fields only (adapters.rs); these two
//! bridges are outside that change and keep their own reading until they get typed sources.

/// Classify a direct harness error without inferring account quota from HTTP throttling.
pub fn classify(message: &str) -> &'static str {
    let m = message.to_ascii_lowercase().replace("not your usage limit", "");
    // "spend cap": Codex's workspace spend caps ("You hit your spend cap set in your workspace…"),
    // which it reports as `usageLimitExceeded` (codex-rs/protocol/src/error.rs).
    if m.contains("usage limit") || m.contains("quota") || m.contains("exceeded your") || m.contains("out of credits") || m.contains("credit limit") || m.contains("insufficient_quota") || m.contains("spend cap") {
        "quota"
    } else if m.contains("rate limit") || m.contains("rate_limit") || m.contains("429") || m.contains("too many requests") {
        "rate_limit"
    } else if m.contains("503 service unavailable") || m.contains("http status 503") {
        "service_unavailable"
    } else if m.contains("enetdown") || m.contains("network is down") {
        // A kernel network-down error is host-scoped. A destination-specific
        // unreachable error is not enough to declare every remote route down.
        "host_offline"
    } else if m.contains("authenticat") || m.contains("401") || m.contains("unauthorized") || m.contains("not logged in") || m.contains("log in") || m.contains("login") || m.contains("oauth") || m.contains("token expired") {
        "auth"
    } else if is_network_error(&m) {
        "network"
    } else {
        "other"
    }
}

/// Connection failures and provider outages (Continuity, AC-83): the request never reached the
/// provider, or the provider answered with a failure of its own. `m` is lower-case.
fn is_network_error(m: &str) -> bool {
    const SIGNS: &[&str] = &[
        "econnrefused", "econnreset", "enotfound", "eai_again", "etimedout", "enetunreach", "ehostunreach", "epipe", "fetch failed", "getaddrinfo", "socket hang up",
        "network is unreachable", "network is down", "no route to host", "connection refused", "connection reset", "connection closed", "connection error", "unable to connect",
        "could not resolve host", "failed to lookup address", "dns error", "name or service not known", "nodename nor servname", "tls handshake", "handshake failed", "certificate",
        "request timed out", "connection timed out", "operation timed out", "stream disconnected", "error sending request", "network error", "waiting for network",
        "502 bad gateway", "503 service unavailable", "504 gateway timeout", "status 502", "status 503", "status 504", "status 529", "status: 502", "status: 503", "status: 504", "status: 529",
        "api error: 5", "overloaded", "bad gateway", "service unavailable", "gateway timeout", "internal server error",
    ];
    SIGNS.iter().any(|s| m.contains(s))
}

