# As the owner, I get my agent back on its cloud account when the connection or the limits come back.

**Steps:**
1. The connection comes back and stays steady for 20 seconds.

**Expected:**
- Overseer moves the agent back to Claude Code or Codex once, by itself, with the same kind of "Switched this agent to …" card. The files and conversation carry over. (Conflict: owner to decide)
- The offline signs go away.
- A connection that keeps dropping never causes a move.

**Covered by:** Covered. `test/ui/scenario-continuity.js`; `test/ui/scenario-standalone-continuity-way-back.js`; `daemon/tests/handoff.rs::ac93_twenty_seconds_steady_switches_the_agent_back_once_after_its_turn`, `::ac93_flapping_never_switches_and_each_forced_return_doubles_the_wait`.
