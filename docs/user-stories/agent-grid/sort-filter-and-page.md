# As the owner, I narrow the grid to what I care about and page through the rest.

**Steps:**
1. Sort by name, type a word in the filter, pick a status, and go to the next page and back.

**Expected:**
- The filter keeps only matching agents, and Clear filters brings all back.
- Going back a page restores each tile's tab, file, scroll position and draft.
- Sort, filter and page survive a reconnect and a reload.

**Covered by:** Partly — the status filter is checked only in a browser render of the grid, not in the app. `test/ui/scenario-agent-grid.js`; `test/ui/scenario-grid-navigation.js`; `test/browser/grid.js`.
