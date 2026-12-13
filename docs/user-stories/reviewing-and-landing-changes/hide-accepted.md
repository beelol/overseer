# As the owner, I switch between everything the agent changed and only what I haven't accepted yet.

**Steps:**
1. Turn on Hide accepted, accept some changes, turn it off, and reload. (Undecided: current behaviour)

**Expected:**
- Off (the default) shows every change. (Undecided: current behaviour)
- On hides accepted changes, shows Accept and Reject, and reads "N left to review". (Undecided: current behaviour)
- The choice is kept after a reload, and in the popped-out Agent view. (Undecided: current behaviour)

**Covered by:** Covered. `test/ui/scenario-review-hide-accepted.js`.
