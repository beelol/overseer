# As the owner, I pick how hard the new agent thinks.

**Steps:**
1. Open the composer's options menu, pick an effort, and start the agent.

**Expected:**
- The menu offers only the efforts that account's model supports.
- The agent runs at the chosen effort.

**Covered by:** Covered. `test/ui/scenario-standalone-starting-agents.js` (Claude Code at the picked effort with `--effort`, Codex at the picked effort on its turn, each menu offering only that model's efforts); `test/ui/scenario-standalone-codex-efforts.js`; `test/ui/scenario-standalone-antigravity.js`.
