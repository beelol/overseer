# As the owner, I open the grid when nothing runs and get a way to start one.

**Steps:**
1. Open the grid with no agents and press Start agent. Later, archive the last agent shown.

**Expected:**
- An empty grid with a Start agent button. Nothing starts by itself.
- Start agent goes to Overseer's chat with my draft kept. (Undecided: current behaviour)
- Archiving the last agent leaves an empty grid, and restoring it brings it back.

**Covered by:** Covered. `test/ui/scenario-grid-entry.js`; `test/ui/scenario-agent-grid.js`.
