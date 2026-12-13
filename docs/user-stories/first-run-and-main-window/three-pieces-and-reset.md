# As the owner, I always find the agents list on the left, the Agent view in the middle and Overseer chat on the right.

**Steps:**
1. Open an agent and the Agent grid, drag a divider, and try the editor's split, move, join and close commands.
2. Run Reset Overseer Layout.

**Expected:**
- Split, move, join and close change nothing. No piece has a tab you can drag.
- Reset brings back Agent view, Agent grid and Overseer chat at their default widths, and closes any stray editor.
- Closing the grid gives its space back to the other pieces.
- Reset also brings popped-out windows back.

**Covered by:** Partly — no test in the run checks that Reset brings popped-out windows back. `test/standalone/scenario-reset-popouts-visible.js` does, but `scripts/test-all` does not run it. Checked: `test/ui/scenario-overseer-window.js` (startup layout, Reset, closing the grid); `test/ui/scenario-standalone-popout.js` and `test/ui/scenario-standalone-resize-slots.js` (editor commands change nothing); `test/ui/scenario-standalone-owner-identity.js` (the grid closes, reopens at its width, stays closed after a restart).
