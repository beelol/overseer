# As the owner, I accept or reject each change, or a whole file, in Diffs.

**Steps:**
1. Turn on Hide accepted. Click Reject on one change, Accept on another, and Accept file or Reject file on a file. (Undecided: current behaviour)

**Expected:**
- Reject puts back only that change on disk. Other changes stay.
- Accept writes nothing. It hides the change and lowers "N left to review". (Undecided: current behaviour)
- If the agent writes the same lines during my click, the agent's text is kept.
- ⌘Z and ⇧⌘Z undo and redo. Marks survive a reload.

**Covered by:** Covered. `test/ui/scenario-hunks.js` (worktree and own-checkout agents, races, reload); `test/ui/scenario-review-compare.js`; `test/ui/scenario-review.js`; `test/ui/scenario-review-typing.js` (real keys).
