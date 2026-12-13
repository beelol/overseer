# As the owner, I pick which account and which of its models a new agent runs on.

**Steps:**
1. Open the agent chip's Claude Code group. Under Accounts pick "Personal"; under Models pick "Opus".
2. Type a task and start it.

**Expected:**
- The menu lists every account and, for the chosen account, its own models, with "Default" first.
- The chip reads "Claude Code · Opus", and the agent runs on that account and model.
- The choice is the default next time and survives a restart.

**Covered by:** Covered. `test/ui/scenario-standalone-starting-agents.js` (a Codex agent started with Enter on a picked model, checked on its run and on Codex's turn); `test/ui/scenario-agent-models.js`; `test/ui/scenario-standalone-antigravity.js`; `test/ui/scenario-standalone-codex-efforts.js`.
