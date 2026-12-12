# First run and the main window

10 stories: 8 Covered, 2 Partly.

### First launch opens as Overseer
**As the owner, I** open Overseer for the first time and see Overseer's own window, not an editor.
**Steps:**
1. Open Overseer.app with a brand-new profile.
**Expected:**
- The theme is Overseer Dark. There is no activity bar, tab strip, breadcrumbs, bottom panel or editor chat.
- The left side shows only the agents list (Hierarchy) and Accounts.
- With no agent yet, Overseer chat fills the window.
- At 1440×900, an agent waiting for permission still shows whole labels and is listed under Needs you as "Approve".

**Covered by:** Covered. `test/ui/scenario-standalone-identity.js` (empty profile: theme, no editor parts, only Hierarchy and Accounts, Overseer chat at full width); `test/ui/scenario-first-launch-width.js` (shipped profile at 1440×900 and narrower).

### The window keeps its three pieces, and Reset puts them back
**As the owner, I** always find the agents list on the left, the Agent view in the middle and Overseer chat on the right.
**Steps:**
1. Open an agent and the Agent grid, drag a divider, and try the editor's split, move, join and close commands.
2. Run Reset Overseer Layout.
**Expected:**
- Split, move, join and close change nothing. No piece has a tab you can drag.
- Reset brings back Agent view, Agent grid and Overseer chat at their default widths, and closes any stray editor.
- Closing the grid gives its space back to the other pieces.
- Reset also brings popped-out windows back.

**Covered by:** Partly — no test in the run checks that Reset brings popped-out windows back. `test/standalone/scenario-reset-popouts-visible.js` does, but `scripts/test-all` does not run it. Checked: `test/ui/scenario-overseer-window.js` (startup layout, Reset, closing the grid); `test/ui/scenario-standalone-popout.js` and `test/ui/scenario-standalone-resize-slots.js` (editor commands change nothing); `test/ui/scenario-standalone-owner-identity.js` (the grid closes, reopens at its width, stays closed after a restart).

### Files open in the File window, never in the main window
**As the owner, I** open a file and it goes to one separate File window, while my main window stays as it was.
**Steps:**
1. In an agent's Code tab, click a file, then ⌘-click a file.
2. Use Open beside, press ⌘N, open Settings and Show Daemon Log.
3. Close File window tabs, then restart the app.
**Expected:**
- A plain click shows the file inside the Agent view.
- Everything else opens as a tab in the File window, named after its agent, for example "main.ts · Fix sign-in".
- In the File window, TypeScript errors are underlined and hover and go-to-definition work.
- Tabs close with × or a middle-click. After a restart the File window's files are still open, and nothing lands in the main window.

**Covered by:** Covered. `test/ui/scenario-standalone-file-window.js` (every route, with a watcher for stray editors; TypeScript checks; tabs; restart); `test/ui/scenario-capabilities-window.js` (a read-only page opens and closes there).

### Nothing the editor opens gets stuck
**As the owner, I** can hit any editor shortcut by accident and never end up with a page stuck over my agents.
**Steps:**
1. Open each of the editor's own pages, previews, diffs, the terminal, side views and new windows, by menu and by shortcut.
**Expected:**
- Each one opens as a File window tab that closes, does nothing, or asks a question that Escape closes.
- Nothing stays in the main window, no extra window opens, and the pieces keep their order and widths.
- ⇧⌘E never replaces the agents list.

**Covered by:** Covered. `test/ui/scenario-standalone-nothing-stuck.js` (every route); `test/ui/scenario-standalone-popout.js` (side bar stays Overseer's, terminal as a File window tab).

### Pop a piece out into its own window, and send it back
**As the owner, I** pop the Agent view, the Agent grid, Overseer chat or an agent's chat into its own window, and send it back later.
**Steps:**
1. Click Pop out on each piece.
2. Pick another agent in the list, and click a grid tile.
3. Click Send back in each window.
**Expected:**
- Each piece gets its own window, titled with the agent's name.
- The popped-out Agent view and agent chat follow the agent I pick. The popped-out grid keeps updating.
- The popped-out Overseer chat shows the same history, scrolled to the latest message.
- Send back puts the piece back at its width. Popping out again reuses the remembered size and place.

**Covered by:** Covered. `test/ui/scenario-standalone-popout.js` (all four pieces, following, Send back, remembered size); `test/ui/scenario-standalone-popout-history.js` (Overseer chat history).

### A restart brings back my windows, layout and place
**As the owner, I** quit and reopen Overseer and find everything where I left it.
**Steps:**
1. Pop out a piece, drag a divider, open an agent's Diffs with a file and a scroll position, pause Follow, and leave a draft in its chat. Leave an agent running.
2. Quit and reopen the app. Also kill the app and reopen it.
**Expected:**
- Each popped-out piece comes back in its own window, on the same display and at the same size, with no extra window.
- If its agent was archived or its display is gone, the piece returns to the main window with no error.
- The divider widths, the selected agent, its tab, file, scroll position, paused Follow, drafts and folded folders all come back.
- The running agent is still running.

**Covered by:** Covered. `test/ui/scenario-standalone-popout-restart.js` (three relaunches, an archived agent, a missing display, after a kill); `test/ui/scenario-restore.js` (view, file, scroll, drafts, running agent); `test/ui/scenario-place.js` (Diffs, Follow and draft); `test/ui/scenario-standalone-resize-slots.js` (widths).

### Drag the dividers between the pieces
**As the owner, I** drag the dividers to give the Agent view or Overseer chat more room.
**Steps:**
1. Drag the divider between the Agent view and Overseer chat, and the one between the grid and the chat.
2. Resize the window, pop a piece out and back, and relaunch.
3. Run Reset Overseer Layout.
**Expected:**
- The widths follow the drag and keep their proportions through a resize, a pop-out and a relaunch.
- Overseer chat never gets narrower than 280 px and the Agent view never narrower than 360 px.
- Reset brings back the default widths.

**Covered by:** Covered. `test/ui/scenario-standalone-resize-slots.js` (real mouse drags); `test/ui/scenario-layout-persist.js` (widths survive a resize, a daemon reconnect and a theme change).

### Jump to a piece (⌥⌘M)
**As the owner, I** press ⌥⌘M, or use Overseer › Jump To, to go straight to a piece.
**Steps:**
1. Press ⌥⌘M and pick Agent Grid, Agent View or Overseer Chat.
2. Do the same while a piece is in its own window.
**Expected:**
- The list shows Hierarchy, Overseer Chat, Agent View, Agent Chat and Agent Grid, once each.
- Picking one puts the keyboard there. Drafts are kept.
- A piece in its own window comes to the front.

**Covered by:** Partly — no test checks that a popped-out window comes to the front (hidden test windows must never take focus), or jumps to Hierarchy or Agent Chat. Checked: `test/ui/scenario-windows.js` (real ⌥⌘M, the app menu, no duplicates, drafts kept); `test/ui/scenario-standalone-design-review.js` (the menu lists every piece).

### Tool windows open on their own and close back to the agents
**As the owner, I** open a tool like Mods or New Agent in its own window and close it to get back.
**Steps:**
1. Click the Mods button beside the Agent grid button. Open New Agent and Extension compatibility.
2. Open Connection and Continuity, Local Models and Audio Mode.
3. Close each one. Quit and reopen the app with a tool window open.
**Expected:**
- Mods, New Agent and Extension compatibility open in normal Mac windows. Opening Mods again reuses its window, at its remembered size.
- Connection and Continuity, Local Models and Audio Mode are short lists that Escape closes.
- The main window never changes. Closing a tool returns to the Agent view.
- After a restart, a tool window comes back showing its page, or not at all. No blank window appears.

**Covered by:** Covered. `test/ui/scenario-standalone-tool-windows.js`; `test/ui/scenario-standalone-tool-restart.js` (two relaunches).

### Clicks and keys act on what I see
**As the owner, I** expect my first click to work wherever the keyboard was, and shortcuts to act only on the agent on screen.
**Steps:**
1. With the keyboard somewhere else, click once on the composer's agent chip, the chat's More button, the Follow/Diffs switch, a tile's pin, or the list's search.
2. With agent A on screen and agents A and B both waiting, press ⌥⌘Y.
3. With no agent on screen, press ⌥⌘Y or run Stop from the command palette.
**Expected:**
- One click does the job.
- ⌥⌘Y answers only agent A.
- With no agent on screen, Overseer asks which agent first and does nothing until one is picked.

**Covered by:** Covered. `test/ui/scenario-first-click.js` (real clicks after moving the keyboard away); `test/ui/scenario-keys-on-screen.js` (real ⌥⌘Y and ⌥⌘J).
