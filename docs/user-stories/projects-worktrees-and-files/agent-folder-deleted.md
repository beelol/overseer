# As the owner, I open an agent whose worktree I deleted and see its history, with a way to remove it.

**Steps:**
1. Delete an agent's folder. Click the agent, look at its grid tile, and click Remove agent.

**Expected:**
- Its chat shows its history and "Its folder was deleted", with Remove agent in place of the reply box. No raw error. (Undecided: current behaviour)
- No turn can start for it. (Undecided: current behaviour)
- Remove agent archives it. (Undecided: current behaviour)

**Covered by:** Covered. `test/ui/scenario-agent-opens-every-time.js` (sections 3 and 7); `daemon/tests/deleted_folder.rs`.
