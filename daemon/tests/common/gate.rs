//! Gate files, the tests' way to hold a fixture at a point and know it got there. The fixture (a
//! daemon test hook or a fixture program) creates an arrival file when it reaches the point and
//! waits until the test creates the gate. A test acts on the arrival itself, never on a guess at
//! how long getting there takes, so a busy machine makes it slower but never makes it fail.

use std::path::Path;
use std::time::{Duration, Instant};

/// How long a test waits for a fixture that is on its way: a hang guard, not a speed limit.
pub const HANG_GUARD: Duration = Duration::from_secs(120);

/// Blocks until `path` exists: the fixture has arrived. Panics, naming `what`, only when the
/// fixture never arrives within the hang guard.
pub fn arrived(path: &Path, what: &str) {
    let end = Instant::now() + HANG_GUARD;
    while !path.exists() {
        assert!(Instant::now() < end, "{what} never happened: {} is missing after {HANG_GUARD:?}", path.display());
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Lets a fixture held at `gate` go on.
pub fn release(gate: &Path) {
    std::fs::write(gate, b"released").unwrap();
}
