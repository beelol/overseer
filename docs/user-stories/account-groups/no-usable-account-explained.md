# As the owner, I am told before I start an agent that no account can run it, and how to fix it.

**Steps:**
1. Put every Codex account in Work and turn Work off.
2. Pick Codex in New Agent.

**Expected:**
- New Agent says "Every Codex account is in a group that is off (Work). Turn one on to start." with a link that opens Accounts. (Undecided: current behaviour)
- With no account at all for that tool, it says "Add an account for this agent." with Add account. (Undecided: current behaviour)

**Covered by:** Partly — the "no account at all" message is not checked. `test/ui/scenario-standalone-account-groups-flows.js` (Codex, group off); `test/ui/scenario-standalone-account-groups-use.js` (Claude Code, group off).
