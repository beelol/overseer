# As the owner, I drag the dividers to give the Agent view or Overseer chat more room.

**Steps:**
1. Drag the divider between the Agent view and Overseer chat, and the one between the grid and the chat.
2. Resize the window, pop a piece out and back, and relaunch.
3. Run Reset Overseer Layout.

**Expected:**
- The widths follow the drag and keep their proportions through a resize, a pop-out and a relaunch.
- Overseer chat never gets narrower than 280 px and the Agent view never narrower than 360 px. (Undecided: current behaviour)
- Reset brings back the default widths.

**Covered by:** Covered. `test/ui/scenario-standalone-resize-slots.js` (real mouse drags); `test/ui/scenario-layout-persist.js` (widths survive a resize, a daemon reconnect and a theme change).
