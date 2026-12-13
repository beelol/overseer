# As the owner, I open one tile full size and come back to the grid as I left it.

**Steps:**
1. On page 2, with a filter and a sort, open a tile's agent.
2. Work in it, then press ⌥⌘G. (Undecided: current behaviour)

**Expected:**
- The agent opens in the Agent view. Overseer's chat and its draft stay.
- Back in the grid: the same page, filter, sort, tile tabs and drafts.

**Covered by:** Covered. `test/ui/scenario-grid-navigation.js`; `test/ui/scenario-agent-grid.js`; `test/ui/scenario-grid-live.js`.
