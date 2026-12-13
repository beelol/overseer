# As the owner, I undo an agent's work back to one of my messages, or start a copy from there.

**Steps:**
1. On one of my messages, choose Rewind to here and confirm.
2. Or choose Fork from here.

**Expected:**
- The confirmation lists every file that goes back. (Undecided: current behaviour)
- After Rewind the files are as they were before that message, the message is back in the reply box, and the chat says how many files were put back. (Undecided: current behaviour)
- Fork makes "<title> (fork)" in its own worktree. The original is untouched. (Undecided: current behaviour)

**Covered by:** Covered. `test/ui/scenario-rewind-fork.js`; `daemon/tests/rewind_fork.rs`. Checked with Claude Code only.
