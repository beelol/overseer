# As the owner, I press ⌥⌘M, or use Overseer › Jump To, to go straight to a piece. (Undecided: current behaviour)

**Steps:**
1. Press ⌥⌘M and pick Agent Grid, Agent View or Overseer Chat. (Undecided: current behaviour)
2. Do the same while a piece is in its own window.

**Expected:**
- The list shows Hierarchy, Overseer Chat, Agent View, Agent Chat and Agent Grid, once each.
- Picking one puts the keyboard there. Drafts are kept.
- A piece in its own window comes to the front.

**Covered by:** Partly — no test checks that a popped-out window comes to the front (hidden test windows must never take focus), or jumps to Hierarchy or Agent Chat. Checked: `test/ui/scenario-windows.js` (real ⌥⌘M, the app menu, no duplicates, drafts kept); `test/ui/scenario-standalone-design-review.js` (the menu lists every piece).
