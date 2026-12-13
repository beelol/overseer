# As the owner, I hear about it when Overseer is not in front, and not when I'm looking at it.

**Steps:**
1. Switch to another app. One agent asks for permission, one finishes, one fails.

**Expected:**
- One notification each, naming the agent and repository, for example "Needs your permission to use Write · shop-api". No repeats. (Undecided: current behaviour)
- None while Overseer is in front.
- Settings can turn off each kind.

**Covered by:** Partly — no test shows a real macOS notification; a log stands in for it, and leaving the app is simulated. The per-kind settings are checked only in the daemon. `daemon/tests/notices.rs`; `test/ui/scenario-notify-agents.js`; `test/ui/scenario-review-at-top.js`.
