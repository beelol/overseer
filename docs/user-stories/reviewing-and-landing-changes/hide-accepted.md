# As the owner, I switch between everything the agent changed and only what I haven't accepted yet.

**Steps:**
1. Turn on Hide accepted, accept some changes, turn it off, and reload.

**Expected:**
- Off (the default) shows every change, read only.
- On hides accepted changes, shows Accept and Reject, and reads "N left to review".
- The choice is kept per worktree after a reload, and in the popped-out Agent view.

**Covered by:** Covered. `test/ui/scenario-review-hide-accepted.js`.
