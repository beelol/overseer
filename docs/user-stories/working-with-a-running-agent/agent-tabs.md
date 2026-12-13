# As the owner, I open an agent and switch between Chat, Code, Diffs and Audit.

**Steps:**
1. Click an agent in the agents list.
2. Switch between the tabs.

**Expected:**
- Chat opens first.
- Code follows the file the agent is editing, at the changed line.
- Diffs shows only the changed files.
- Audit shows one short row per action, which opens to the full command, output or change.

**Covered by:** Covered. `test/ui/scenario-agent-head.js`; `test/ui/scenario-agent-opens-every-time.js`; `test/ui/scenario-standalone-owner-report.js` (Audit rows).
