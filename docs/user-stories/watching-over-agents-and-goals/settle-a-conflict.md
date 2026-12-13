# As the owner, I see when two agents change the same lines and choose what to do.

**Steps:**
1. Two agents edit the same lines of a file.
2. On the conflict card in Overseer's chat, choose Assign, Sequence, Share or Dismiss.

**Expected:**
- The card names both agents and the file and line.
- The choice is carried out. For example, Sequence holds one agent until the other finishes.

**Covered by:** Partly — the app test only opens the Assign menu; no choice is carried out in the app. `test/ui/scenario-oversight.js`; `daemon/tests/overseer.rs::ac192_conflicts_between_agents_in_flight`, `::ac192_area_lines_and_card_actions`.
