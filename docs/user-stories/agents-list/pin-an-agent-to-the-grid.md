# As the owner, I pin an agent so it is always first in the Agent grid.

**Steps:**
1. Click Pin to Grid on an agent's row. Open the grid, reload, then Unpin from the tile.

**Expected:**
- The pinned agent is the first tile, and stays pinned after a reload.
- Unpinning updates the row, and the agent goes back to its normal place.

**Covered by:** Covered. `test/ui/scenario-dragout.js`; `test/ui/scenario-sidebar.js`.
