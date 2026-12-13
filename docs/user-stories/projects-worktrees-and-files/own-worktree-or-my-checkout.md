# As the owner, I start an agent in its own worktree, or in my own folder.

**Steps:**
1. In New Agent, start an agent. It always gets its own worktree.
2. Start another with Work in my checkout from the "…" menu.

**Expected:**
- The first agent works in its own copy. Files listed in `.worktreeinclude` are copied in, and the repository's setup command runs first, shown in Chat and Audit. (Undecided: current behaviour)
- A failing setup holds the agent with Continue without it, Run it again and Stop the agent. (Undecided: current behaviour)
- The agent started with Work in my checkout edits my folder directly, for that agent only.
- My own uncommitted work there is kept.

**Covered by:** Partly — the test still checks a Worktree checkbox remembered per repository, which the owner removed; Work in my checkout from the "…" menu is not checked. `test/ui/scenario-worktree-setup.js`; `daemon/tests/worktree_setup.rs`; `daemon/tests/protocol.rs::ac22_current_checkout_preserves_preexisting_work`.
