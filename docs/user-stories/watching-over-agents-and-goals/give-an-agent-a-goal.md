# As the owner, I give an agent a goal so it keeps going until the goal holds.

**Steps:**
1. In the agent's chat menu, choose Set goal…, type the condition, and choose how it is checked. (Undecided: current behaviour)
2. When it waits on me, click Holds or Not yet. Later, Clear it.

**Expected:**
- The agent's row shows "Goal: Waiting on you". The chat shows the condition and its state.
- Holds marks it done. Clear leaves a "Cleared by the owner" record. (Undecided: current behaviour)

**Covered by:** Partly — no test uses Set goal…; the goal is made through the daemon. Holds and Clear are clicked in the app. `test/ui/scenario-goals.js`; `daemon/tests/goals.rs`.
