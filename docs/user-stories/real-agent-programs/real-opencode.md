# As the owner, I run an OpenCode agent on a local model.

**Steps:**
1. Add a local-models account, start an OpenCode task, follow its edits, send a follow-up and stop it.

**Expected:**
- It works in its own worktree, Follow moves across files, and the follow-up and stop work.

**Covered by:** Partly — the test runs the real `opencode` program against a stand-in model, but only when `opencode` is installed on the Mac, and it starts the agent through an older menu flow. A real local model is tested only by `test/local/opencode-serve-live.js`, which the run skips. `test/ui/scenario-main.js`; `daemon/tests/local_runs.rs`.
