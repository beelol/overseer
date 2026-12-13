# As the owner, I see a merge stop on conflicts and cancel it safely.

**Steps:**
1. Merge an agent whose change conflicts with main, and confirm. Click Cancel merge.

**Expected:**
- The chat says "Merge stopped: conflicts in a.txt" with Finish merge and Cancel merge. Main is untouched. (Undecided: current behaviour)
- Cancel puts the worktree back exactly as it was.

**Covered by:** Covered. `test/ui/scenario-review-merge.js` (section 4); `daemon/tests/review_merge.rs::ac243_cancel_restores_the_pre_merge_worktree_and_open_pr_refuses_mid_merge`. Finishing the merge with the agent's help is checked only in the daemon and the LIVE `test/ui/scenario-merge.js`.
