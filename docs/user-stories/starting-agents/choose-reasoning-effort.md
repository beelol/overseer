# As the owner, I pick how hard the new agent thinks.

**Steps:**
1. Open the composer's options menu, pick an effort, and start the agent.

**Expected:**
- The menu offers only the efforts that account's model supports.
- The agent runs at the chosen effort.

**Covered by:** Partly — only Antigravity is checked to run at the chosen effort. For Claude Code and Codex only the menu's list is checked. `test/ui/scenario-standalone-codex-efforts.js`; `test/ui/scenario-standalone-antigravity.js`.
