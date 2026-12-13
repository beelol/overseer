# As the owner, I merge an agent's finished work from its chat or its review.

**Steps:**
1. Click Merge into main in the agent's chat or in Diffs.
2. Read the files, edit the message, choose Squash, Merge commit or Rebase, and confirm. (Undecided: current behaviour)

**Expected:**
- One confirmation lists the files that will land, shows untracked files apart, says Git hooks will run, and proposes a message from the agent's own summary. (Undecided: current behaviour)
- Squash lands one commit with my message. The pre-commit hook runs. (Undecided: current behaviour)
- Afterwards the chat, the list, the grid tile and the review read "Merged into main (abc1234)", and the chat offers Clean up.
- Nothing merges unless I confirm. A target checkout with uncommitted changes is refused.

**Covered by:** Covered. `test/ui/scenario-review-merge.js` (sections 2 to 3b); `daemon/tests/review_merge.rs`; `daemon/tests/protocol.rs::ac44_refuses_dirty_target_active_runs_and_current_checkout_tasks`. The refusal is shown in the app only by the LIVE `test/ui/scenario-merge.js`.
