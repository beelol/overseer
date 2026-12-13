# As the owner, I never install Claude Code, Codex or OpenCode by hand.

**Steps:**
1. Start Overseer for the first time and look at each tool under Accounts.
2. Start a Claude Code agent before it is installed. If a tool failed, press Try again.

**Expected:**
- Rows say "Installing…", or "Could not be installed" with a plain reason and Try again. Overseer tries once.
- An agent started early waits ("Installing Claude Code…"), then runs.
- The agent menu shows each tool's version.

**Covered by:** Covered. `test/ui/scenario-standalone-pinned-harnesses.js`; `daemon/tests/harness_pins.rs`.
