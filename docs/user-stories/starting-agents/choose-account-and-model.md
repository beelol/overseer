# As the owner, I pick which account and which of its models a new agent runs on.

**Steps:**
1. Open the agent chip's Claude Code group. Under Accounts pick "Personal"; under Models pick "Opus".
2. Type a task and start it.

**Expected:**
- The menu lists every account and, for the chosen account, its own models, with "Default" first.
- The chip reads "Claude Code · Opus", and the agent runs on that account and model.
- The choice is the default next time and survives a restart.

**Covered by:** Partly — checked end to end for Claude Code and Antigravity only. For Codex the model list is shown, but no test starts a Codex agent on a picked model. `test/ui/scenario-agent-models.js`; `test/ui/scenario-standalone-antigravity.js`; `test/ui/scenario-standalone-codex-efforts.js` (the Codex list only).
