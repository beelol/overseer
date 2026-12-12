# The agents list

11 stories: 9 Covered, 2 Partly.

### Agents grouped by repository, children under their parent
**As the owner, I** see every agent under its repository, with the agents it started nested under it.
**Steps:**
1. Start agents in shop-api and web-app. One of them starts child agents.
2. Look at the list on the left.
**Expected:**
- Each repository is a group with its agents under it. Children sit one level under their parent.
- Each row has a plain icon and a status mark: done and not reviewed, reviewed, needs you, failed, working.
- Arrow keys move through the rows and fold or open them.

**Covered by:** Covered. `test/ui/scenario-sidebar.js`; `test/ui/scenario-center.js`.

### Needs you at the top
**As the owner, I** see the agents waiting for my answer first.
**Steps:**
1. Two agents ask for permission while others work, finish or fail.
2. Look at the top of the list and at the status bar.
**Expected:**
- "Needs you" is the first group, with a plain count (2), listing only agents that wait for me, each with what it asks ("Approve").
- The status bar shows the same count.
- A program stuck at a prompt such as "Continue? [y/N]" also lands in Needs you.

**Covered by:** Partly — permission requests are checked in the list. A program stuck at a prompt is checked only in the daemon. `test/ui/scenario-sidebar.js`; `test/ui/scenario-review-at-top.js`; `test/ui/scenario-keyboard.js`; `daemon/tests/needs_you_requests.rs::a_prompt_with_no_line_end_needs_you_and_your_reply_goes_on`.

### To review: finished work I haven't looked at
**As the owner, I** see which finished agents I haven't reviewed, and the mark goes when I open one.
**Steps:**
1. Three agents finish. Look under Needs you, and click one agent in To review.
**Expected:**
- "To review" sits right under Needs you, with a count, newest first.
- Each repository row says how many of its agents are left to review.
- Clicking a row opens that agent and clears only its mark. When none are left, the group goes away.
- Opening a child agent keeps its parent's mark. Opening the Agent grid marks nothing reviewed.

**Covered by:** Covered. `test/ui/scenario-review-at-top.js`; `test/ui/scenario-review-marks.js`; `test/ui/scenario-child-review-mark.js`.

### Clicking an agent opens it every time, and nothing else moves
**As the owner, I** click an agent and it shows in the middle, without the layout changing.
**Steps:**
1. Click an agent. Close its Agent view. Click it again.
2. Click two agents quickly.
3. While Overseer starts an agent on its own, keep typing in Overseer's chat.
**Expected:**
- The agent opens in the middle every time. The widths don't change.
- Two quick clicks end on the second agent.
- An agent whose files can't be read shows its title and one plain sentence.
- An agent Overseer starts doesn't take over the view or the keyboard.

**Covered by:** Covered. `test/ui/scenario-agent-opens-every-time.js`; `test/ui/scenario-own-layout.js`.

### Search and filter the list
**As the owner, I** find an agent by any word I remember, or show only one kind of agent.
**Steps:**
1. With 300 agents, click Search Agents and type a title, a word from the prompt or output, a file, a repository, an account or a status.
2. Clear the search.
3. From the "…" menu choose Filter Agents… and pick a status.
**Expected:**
- The matches show in under 200 ms, and the header says "N matches".
- Clearing the search brings the whole list back, with the same agent selected.
- The filters are All, Working, Needs you, To review, Done and Failed.
- An empty result says why, with a Show All Agents button.

**Covered by:** Partly — only the Failed filter is applied in a test, and it is opened by its command rather than the "…" menu. `test/ui/scenario-sidebar-search.js`; `test/ui/scenario-search-empty-state.js`; `test/ui/scenario-history.js`.

### Stop or archive an agent from its row
**As the owner, I** stop or put away an agent from its row, without hitting the wrong row.
**Steps:**
1. Point at a working agent's row and click Stop.
2. Point at a finished agent's row and click Archive, or press ⌘⌫.
3. Click again without moving the mouse.
4. Show the Archived group and click Restore.
**Expected:**
- A stopped agent moves to To review at once. An archived agent's row goes at once.
- The second click does nothing to the row that slid under the mouse.
- Restore puts the agent back under its repository.

**Covered by:** Covered. `test/ui/scenario-row-guard-stop.js`; `test/ui/scenario-row-guard-archive.js`; `test/ui/scenario-sidebar.js`.

### Collapse All keeps what waits for me in sight
**As the owner, I** fold the whole list without hiding the agents that need me.
**Steps:**
1. With an agent in Needs you and one in To review, click Collapse All.
**Expected:**
- Repositories fold. Needs you and To review stay open.

**Covered by:** Covered. `test/ui/scenario-collapse-keeps-needs.js`.

### Hundreds of finished agents stay tidy
**As the owner, I** keep months of agents without the list becoming a wall.
**Steps:**
1. Have 300 finished agents.
2. Run Clean Up Archived Worktrees with three archived agents, one with uncommitted work.
3. Set an age after which finished agents are archived.
**Expected:**
- Search still answers in under 200 ms.
- Clean-up removes only clean worktrees and asks again before discarding uncommitted work. Branches are kept.
- Agents older than the chosen age are archived by themselves.

**Covered by:** Covered. `test/ui/scenario-history.js`.

### Open an agent to the side, or drag it into the middle
**As the owner, I** look at an agent's chat beside the rest, or drag an agent into the middle to open it.
**Steps:**
1. Right-click an agent and choose Open to the Side.
2. Drag another agent's row into the middle of the window.
**Expected:**
- Open to the Side opens that agent's chat in its own window. Overseer's chat stays put. Send back returns it.
- The dragged agent opens in the Agent view, and nothing else moves.

**Covered by:** Covered. `test/ui/scenario-open-to-side-way-back.js`; `test/ui/scenario-dragout.js`.

### Pin an agent to the grid
**As the owner, I** pin an agent so it is always first in the Agent grid.
**Steps:**
1. Click Pin to Grid on an agent's row. Open the grid, reload, then Unpin from the tile.
**Expected:**
- The pinned agent is the first tile, and stays pinned after a reload.
- Unpinning updates the row, and the agent goes back to its normal place.

**Covered by:** Covered. `test/ui/scenario-dragout.js`; `test/ui/scenario-sidebar.js`.

### Work through Needs you with the keyboard
**As the owner, I** go through everything waiting on me without the mouse.
**Steps:**
1. Press ⌥⌘J to go to the next agent that needs me. Press ⌥⌘Y to allow or ⌥⌘⌫ to deny.
2. Keep pressing ⌥⌘J. Press ⌥⌘A to switch agents and ⌥⌘. to stop one.
**Expected:**
- ⌥⌘J opens the next waiting agent's chat. ⌥⌘Y and ⌥⌘⌫ answer it, and the agent goes on.
- After that, ⌥⌘J visits the agents to review, and each visit clears its mark.
- ⌥⌘A opens a searchable agent list. ⌥⌘. stops the chosen agent.

**Covered by:** Covered. `test/ui/scenario-keyboard.js` (real key presses).
