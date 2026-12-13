# As the owner, I am asked at most once per repository whether to trust it, and never about an agent's worktree.

**Steps:**
1. Start an agent in a repository the app has never opened, then a second one there.
2. Open an unrelated folder by hand.

**Expected:**
- The one question names the repository, not the worktree. The second agent causes none.
- A folder opened by hand still opens in Restricted Mode.

**Covered by:** Covered. `test/ui/scenario-agent-folder-trust.js`.
