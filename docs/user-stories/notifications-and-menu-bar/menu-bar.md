# As the owner, I see and answer what waits on me from the menu bar, without opening the window.

**Steps:**
1. Click Overseer in the menu bar. Press Allow once or Deny on a waiting request, and pick an agent under To review.
2. Stop the daemon and click the item again.

**Expected:**
- Needs you, then To review, then a summary such as "3 working · 1 to review", then the repositories.
- The answers reach the agent. Picking an agent opens Overseer at it.
- With the daemon stopped, the item says so and Start Overseer brings it back. (Undecided: current behaviour)

**Covered by:** Partly — the normal run checks only what the daemon gives the menu and the answers it takes. The real menu is checked only by ON SCREEN tests, which the normal run skips. `daemon/tests/menubar.rs`; `test/ui/scenario-menubar.js` and `test/ui/scenario-menubar-review.js` (ON SCREEN).
