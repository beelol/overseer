# As the owner, I start an agent in its own worktree, or in my own folder.

**Steps:**
1. In New Agent, leave Worktree ticked (the default) and start an agent.
2. Start another with Worktree unticked.

**Expected:**
- The ticked agent works in its own copy. Files listed in `.worktreeinclude` are copied in, and the repository's setup command runs first, shown in Chat and Audit.
- A failing setup holds the agent with Continue without it, Run it again and Stop the agent.
- The unticked agent edits my folder directly, and New Agent remembers that choice for the repository.
- My own uncommitted work there is kept.

**Covered by:** Covered. `test/ui/scenario-worktree-setup.js`; `daemon/tests/worktree_setup.rs`; `daemon/tests/protocol.rs::ac22_current_checkout_preserves_preexisting_work`.
