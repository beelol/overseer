# As the owner, I ask Overseer to find a checkout on this Mac by name and add it.

**Steps:**
1. In Overseer's chat, ask it to find "shop-api" and add it.

**Expected:**
- Overseer lists matching checkouts, leaving out copies and its own worktrees. (Undecided: current behaviour)
- The chosen one becomes a project.

**Covered by:** Partly — the daemon's search is checked directly; no app test goes through Overseer's chat. `daemon/tests/find_repos.rs`.
