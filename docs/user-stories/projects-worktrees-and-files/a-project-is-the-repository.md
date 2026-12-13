# As the owner, I see each repository once in the list, with all its agents, even ones in its worktrees.

**Steps:**
1. Start an agent in a repository. Open a Claude Code session from one of its worktrees. Start an agent inside that worktree. (Undecided: current behaviour)

**Expected:**
- The list shows one project named after the repository, with all three agents.

**Covered by:** Covered. `test/ui/scenario-worktree-session-project.js`; `daemon/tests/find_repos.rs`.
