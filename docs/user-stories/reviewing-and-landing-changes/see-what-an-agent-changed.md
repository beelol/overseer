# As the owner, I open an agent's Diffs and see every file it changed since its task started.

**Steps:**
1. Open an agent and click Diffs.
2. Click Latest run, Entire worktree, then Since task start.

**Expected:**
- Diffs opens on "Since task start" and lists every changed file, including ones the agent committed and new untracked files.
- Latest run shows only the last turn's files. Entire worktree shows the agent's branch against where it started.
- Deleted and renamed files read clearly. An agent with no changes says so.

**Covered by:** Covered. `test/ui/scenario-review-compare.js`; `test/ui/scenario-review-merge.js` (sections 1 and 5); `daemon/tests/review_merge.rs`.
