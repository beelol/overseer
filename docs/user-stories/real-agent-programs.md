# Real agent programs

4 stories: 1 Partly, 3 Needs the owner/live.

The stories above run with scripted stand-ins. These check that the real programs work.

### A real Claude Code agent works end to end
**As the owner, I** run a real Claude Code agent on my login.
**Steps:**
1. Start a small Claude Code task. Allow its request, send a follow-up and stop a turn.
**Expected:**
- The request waits for me, the allowed edit lands, the follow-up works and Stop interrupts.

**Covered by:** Needs the owner/live. `test/ui/scenario-claude-live.js`, `test/ui/scenario-conversation-live.js`, `test/ui/scenario-live-gatej.js` (all LIVE).

### A real Codex agent works end to end
**As the owner, I** run a real Codex agent on my ChatGPT login.
**Steps:**
1. Start a small Codex task. Allow one command, deny another, and send a follow-up.
**Expected:**
- Allow, deny and stop behave as in Codex, and edits land in the worktree.

**Covered by:** Needs the owner/live. `test/ui/scenario-codex-approval.js`, `test/ui/scenario-codex-follow.js`, `test/ui/scenario-codex-live.js`, `test/ui/scenario-merge.js` (all LIVE). The normal run replays recorded Codex output.

### A real Antigravity agent works end to end
**As the owner, I** run an Antigravity agent on this Mac's sign-in.
**Steps:**
1. Start a task in Ask first. Allow its edit, deny its command, and send a follow-up.
**Expected:**
- The allowed edit happens, and the follow-up remembers the first turn.

**Covered by:** Needs the owner/live. `test/ui/scenario-standalone-antigravity-live.js` (LIVE). The normal run replays recorded sessions in `test/ui/scenario-standalone-antigravity.js`.

### A real OpenCode agent works end to end
**As the owner, I** run an OpenCode agent on a local model.
**Steps:**
1. Add a local-models account, start an OpenCode task, follow its edits, send a follow-up and stop it.
**Expected:**
- It works in its own worktree, Follow moves across files, and the follow-up and stop work.

**Covered by:** Partly — the test runs the real `opencode` program against a stand-in model, but only when `opencode` is installed on the Mac, and it starts the agent through an older menu flow. A real local model is tested only by `test/local/opencode-serve-live.js`, which the run skips. `test/ui/scenario-main.js`; `daemon/tests/local_runs.rs`.
