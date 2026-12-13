# As the owner, I expect a new worktree to start from the remote's latest main, without my own branches moving.

**Steps:**
1. Start a worktree agent where the remote's main is ahead of mine. (Undecided: current behaviour)

**Expected:**
- The worktree starts at the remote's latest commit, and my branches don't move. (Undecided: current behaviour)
- Offline or with no remote, it starts from my local branch and the chat says so. (Undecided: current behaviour)

**Covered by:** Partly — checked only in the daemon; no app test checks the note in the chat. `daemon/tests/worktree_base.rs`.
