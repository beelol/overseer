# As the owner, I come back and first see one line about what happened.

**Steps:**
1. Leave Overseer closed while agents finish in two repositories, and one fails.
2. Open Overseer. Ask "What happened while I was away?".

**Expected:**
- The newest message is one line, for example "While you were away: 4 finished and 1 failed in shop-api; 3 finished in docs."
- Asking gives the same line, with no model turn. (Undecided: current behaviour)
- Coming back again updates that line instead of adding another. (Undecided: current behaviour)

**Covered by:** Covered. `test/ui/scenario-away.js` (a window reload stands in for being away); `test/ui/scenario-standalone-owner-slots.js`; `daemon/tests/overseer_brain.rs::ac253_overseer_leads_with_what_happened_while_you_were_away`.
