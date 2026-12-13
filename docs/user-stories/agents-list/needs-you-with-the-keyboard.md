# As the owner, I go through everything waiting on me without the mouse.

**Steps:**
1. Press ⌥⌘J to go to the next agent that needs me. Press ⌥⌘Y to allow or ⌥⌘⌫ to deny.
2. Keep pressing ⌥⌘J. Press ⌥⌘A to switch agents and ⌥⌘. to stop one. (Undecided: current behaviour)

**Expected:**
- ⌥⌘J opens the next waiting agent's chat. ⌥⌘Y and ⌥⌘⌫ answer it, and the agent goes on.
- After that, ⌥⌘J visits the agents to review, and each visit clears its mark.
- ⌥⌘A opens a searchable agent list. ⌥⌘. stops the chosen agent.

**Covered by:** Covered. `test/ui/scenario-keyboard.js` (real key presses).
