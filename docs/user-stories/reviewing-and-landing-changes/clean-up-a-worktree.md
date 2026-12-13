# As the owner, I remove a finished agent's worktree without losing work by accident.

**Steps:**
1. After merging, click Clean up in the agent's chat, or choose Clean Up Worktree….

**Expected:**
- A worktree with a running agent can't be removed.
- Uncommitted work is removed only after I confirm.
- The branch is kept. My own checkout is never removed. (Undecided: current behaviour)

**Covered by:** Partly — no app test clicks Clean up or Clean Up Worktree… for one agent; that is checked only in the daemon. Cleaning up all archived worktrees is checked in the app. `daemon/tests/protocol.rs::ac24_cleanup_reports_and_preserves_until_confirmed`; `test/ui/scenario-history.js`.
