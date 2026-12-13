# As the owner, I open the grid when nothing runs and get a way to start one.

**Steps:**
1. Open the grid with no agents and press New agent. Later, archive the last agent shown.

**Expected:**
- An empty grid with a New agent button. Nothing starts by itself.
- New agent goes to Overseer's chat with my draft kept.
- Archiving the last agent leaves an empty grid, and restoring it brings it back.

**Covered by:** Covered. `test/ui/scenario-grid-entry.js`; `test/ui/scenario-agent-grid.js`.
