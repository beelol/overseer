# As the owner, I keep months of agents without the list becoming a wall.

**Steps:**
1. Have 300 finished agents.
2. Run Clean Up Archived Worktrees with three archived agents, one with uncommitted work.
3. Set an age after which finished agents are archived.

**Expected:**
- Search still answers in under 200 ms.
- Clean-up removes only clean worktrees and asks again before discarding uncommitted work. Branches are kept.
- Agents older than the chosen age are archived by themselves.

**Covered by:** Covered. `test/ui/scenario-history.js`.
