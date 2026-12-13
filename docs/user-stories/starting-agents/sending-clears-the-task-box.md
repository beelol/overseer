# As the owner, I press Enter and see the box empty right away, with a "sent" sign.

**Steps:**
1. In New Agent, type a task and press Enter.

**Expected:**
- The box is empty within one second and stays empty.
- A "sent" sign shows within one second.
- A draft I haven't sent survives an app restart. (Undecided: current behaviour)

**Covered by:** Covered. `test/ui/scenario-composer-friction.js`; `test/ui/scenario-composer-restoration.js`.
