# As the owner, I look at an agent's chat beside the rest, or drag an agent into the middle to open it.

**Steps:**
1. Right-click an agent and choose Open to the Side.
2. Drag another agent's row into the middle of the window.

**Expected:**
- Open to the Side opens that agent's chat in its own window. Overseer's chat stays put. Send back returns it.
- The dragged agent opens in the Agent view, and nothing else moves.

**Covered by:** Covered. `test/ui/scenario-open-to-side-way-back.js`; `test/ui/scenario-dragout.js`.
