# As the owner, I stop Overseer while it answers, and retry a message it couldn't answer.

**Steps:**
1. While Overseer answers, click Stop, which takes Send's place. (Undecided: current behaviour)
2. Under a message Overseer couldn't answer, click Retry.

**Expected:**
- Stop ends Overseer's turn and Send comes back.
- Retry sends the same words once. (Undecided: current behaviour)

**Covered by:** Covered. `test/ui/scenario-owner-chat-controls.js`.
