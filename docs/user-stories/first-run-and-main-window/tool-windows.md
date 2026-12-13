# As the owner, I open a tool like Mods or New Agent in its own window and close it to get back.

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
