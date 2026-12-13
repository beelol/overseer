# As the owner, I type into an agent's file in Diffs, or in Code's Manual Edit, and save it, without losing my edit when the agent writes the same file.

**Steps:**
1. In Diffs, type into a changed line and click Save your edits (or ⌘S).
2. In Code, use Manual Edit (⌥⌘E), type and press ⌘S. (Undecided: current behaviour)
3. Leave an edit unsaved while the agent writes the same line, then reload.

**Expected:**
- Saving writes my text to that agent's worktree only.
- When the agent writes the same line, both versions are kept and my draft is not overwritten.
- After a reload, the draft is back.
- A file that leads outside the folder through a link can't be edited.

**Covered by:** Covered. `test/ui/scenario-review.js` (the agent's write is a scripted write to disk); `test/ui/scenario-review-typing.js` (real keystrokes); `test/ui/scenario-review-files.js`.
