# As the owner, I give Overseer a goal such as "keep going until both agents finish and are reviewed".

**Steps:**
1. Tell Overseer the goal and say Yes to its proposal.

**Expected:**
- Overseer's chat shows "Overseer goal · <condition> · Set by owner". (Undecided: current behaviour)
- Overseer keeps checking until the goal holds, and stops when it holds or can't make progress.

**Covered by:** Partly — in the app the message and the Yes go through the daemon, and only the goal line is checked. `test/ui/scenario-goals.js`; `daemon/tests/overseer_goals.rs`.
