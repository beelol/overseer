# As the owner, I choose Auto, Accept edits or Ask first, and every new agent starts in that mode, whatever tool it uses.

**Steps:**
1. Open the permission chip in the composer and choose Accept edits.
2. Start an agent and read its header.

**Expected:**
- The chip starts on Auto and offers Auto, Accept edits and Ask first.
- Every composer, and the phone, shows the same saved mode.
- The new agent's header says its mode. An agent moved from Claude Code to Codex keeps it.

**Covered by:** Covered. `test/ui/scenario-standalone-starting-agents.js` (Accept edits chosen on the composer's chip, agents started with Enter, the header, Claude Code's `--permission-mode` and Codex's thread approval and sandbox); `test/ui/scenario-standalone-permission-mode.js`.
