# As the owner, I install a skills library and turn it on, so my agents get those skills the way each tool expects.

**Steps:**
1. Preview and install a skills library, switch it on, and start an agent.

**Expected:**
- Before installing, the card lists the skills and which tools support them.
- Switched on, the next turn gets the skills natively in Claude Code, Codex and OpenCode, not pasted into the prompt.
- Switched off, the next turn has none.

**Covered by:** Partly — the app test turns the library on and off but starts no agent; delivery to a turn is checked in the daemon. `test/ui/scenario-tstack-library.js`; `test/ui/scenario-mods-compare.js`; `daemon/tests/mod_skills_delivery.rs`.
