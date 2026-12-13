# As the owner, I keep my agents if Overseer's background program crashes or restarts.

**Steps:**
1. With agents running, the daemon is killed and starts again.

**Expected:**
- The app briefly shows "disconnected", starts the daemon again and reconnects. Layout and drafts are kept. (Undecided: current behaviour)
- An agent still running is picked up again, never started twice. Output it wrote meanwhile is kept.
- An agent whose process died is shown as lost, and never restarted on its own.

**Covered by:** Partly — no test checks how a picked-up or lost agent looks in the app. `daemon/tests/protocol.rs::ac05_ac07_state_survives_daemon_crash_and_reattaches`, `::ac07_lost_session_is_reported_not_running`; `daemon/tests/shared_launch.rs`; `test/ui/scenario-main.js`; `test/ui/scenario-layout-persist.js`.
