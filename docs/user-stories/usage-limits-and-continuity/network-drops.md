# As the owner, I don't lose work when the connection drops.

**Steps:**
1. The network goes off while an agent works, with no local model to use.

**Expected:**
- The status bar and the agents list say Overseer is offline, with the reason.
- The agent waits instead of failing: one "Waiting for a connection" card says "Your message is kept", with Use a local model now, Retry now and Stop.
- When the connection comes back, the kept message is sent once and the turn finishes.
- After 36 hours it stops and says so.

**Covered by:** Covered. `test/ui/scenario-continuity.js` (offline signs, waiting card, Needs you count, the 36-hour end); `daemon/tests/handoff.rs::ac92_wait_and_retry_never_fail`; `daemon/tests/continuity.rs::ac83_offline_is_told_from_an_outage`.
