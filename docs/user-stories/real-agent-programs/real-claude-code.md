# As the owner, I run a real Claude Code agent on my login.

**Steps:**
1. Start a small Claude Code task. Allow its request, send a follow-up and stop a turn.

**Expected:**
- The request waits for me, the allowed edit lands, the follow-up works and Stop interrupts.

**Covered by:** Needs the owner/live. `test/ui/scenario-claude-live.js`, `test/ui/scenario-conversation-live.js`, `test/ui/scenario-live-gatej.js` (all LIVE).
