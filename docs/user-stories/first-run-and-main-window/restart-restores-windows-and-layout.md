# As the owner, I quit and reopen Overseer and find everything where I left it.

**Steps:**
1. Pop out a piece, drag a divider, open an agent's Diffs with a file and a scroll position, pause Follow, and leave a draft in its chat. Leave an agent running.
2. Quit and reopen the app. Also kill the app and reopen it.

**Expected:**
- Each popped-out piece comes back in its own window, on the same display and at the same size, with no extra window.
- If its agent was archived or its display is gone, the piece returns to the main window with no error. (Undecided: current behaviour)
- The divider widths, the selected agent, its tab, file, scroll position, paused Follow, drafts and folded folders all come back.
- The running agent is still running.

**Covered by:** Covered. `test/ui/scenario-standalone-popout-restart.js` (three relaunches, an archived agent, a missing display, after a kill); `test/ui/scenario-restore.js` (view, file, scroll, drafts, running agent); `test/ui/scenario-place.js` (Diffs, Follow and draft); `test/ui/scenario-standalone-resize-slots.js` (widths).
