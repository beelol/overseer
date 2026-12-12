# The Agent grid

6 stories: 5 Covered, 1 Partly.

### See up to nine agents at once
**As the owner, I** watch many agents at once, nine to a page.
**Steps:**
1. With 12 agents, press ⌥⌘G or the grid button.
**Expected:**
- Nine tiles show, with "Page 1 of 2 · 12 agents".
- Each tile is the real Agent view, with its tabs, updating live.
- Opening the grid starts nothing and marks nothing reviewed.

**Covered by:** Covered. `test/ui/scenario-agent-grid.js`; `test/ui/scenario-grid-live.js`; `test/ui/scenario-grid-entry.js`; `test/ui/scenario-grid-workspace.js`.

### Act on an agent from its tile
**As the owner, I** answer, stop or message an agent without leaving the grid.
**Steps:**
1. Click Allow in one tile and Deny in another.
2. Press Stop in a working tile.
3. Type a reply in two tiles and send each.
**Expected:**
- Each answer, stop and reply reaches only its own agent. Drafts in other tiles stay.

**Covered by:** Covered. `test/ui/scenario-grid-live.js`.

### Sort, filter and page through the grid
**As the owner, I** narrow the grid to what I care about and page through the rest.
**Steps:**
1. Sort by name, type a word in the filter, pick a status, and go to the next page and back.
**Expected:**
- The filter keeps only matching agents, and Clear filters brings all back.
- Going back a page restores each tile's tab, file, scroll position and draft.
- Sort, filter and page survive a reconnect and a reload.

**Covered by:** Partly — the status filter is checked only in a browser render of the grid, not in the app. `test/ui/scenario-agent-grid.js`; `test/ui/scenario-grid-navigation.js`; `test/browser/grid.js`.

### Open an agent from the grid and come back
**As the owner, I** open one tile full size and come back to the grid as I left it.
**Steps:**
1. On page 2, with a filter and a sort, open a tile's agent.
2. Work in it, then press ⌥⌘G.
**Expected:**
- The agent opens in the Agent view. Overseer's chat and its draft stay.
- Back in the grid: the same page, filter, sort, tile tabs and drafts.

**Covered by:** Covered. `test/ui/scenario-grid-navigation.js`; `test/ui/scenario-agent-grid.js`; `test/ui/scenario-grid-live.js`.

### Closing the grid puts the keyboard back
**As the owner, I** close the grid and keep typing where I was.
**Steps:**
1. Open the grid from the list's header, then close it.
**Expected:**
- The keyboard is in the Agent view or Overseer's chat, never nowhere.

**Covered by:** Covered. `test/ui/scenario-grid-close-focus.js`; `test/ui/scenario-agent-grid.js`; `test/ui/scenario-view-navigation-order.js`.

### The grid with no agents
**As the owner, I** open the grid when nothing runs and get a way to start one.
**Steps:**
1. Open the grid with no agents and press New agent. Later, archive the last agent shown.
**Expected:**
- An empty grid with a New agent button. Nothing starts by itself.
- New agent goes to Overseer's chat with my draft kept.
- Archiving the last agent leaves an empty grid, and restoring it brings it back.

**Covered by:** Covered. `test/ui/scenario-grid-entry.js`; `test/ui/scenario-agent-grid.js`.
