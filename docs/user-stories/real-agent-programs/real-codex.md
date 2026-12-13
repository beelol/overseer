# As the owner, I run a real Codex agent on my ChatGPT login.

**Steps:**
1. Start a small Codex task. Allow one command, deny another, and send a follow-up.

**Expected:**
- Allow, deny and stop behave as in Codex, and edits land in the worktree.

**Covered by:** Needs the owner/live. `test/ui/scenario-codex-approval.js`, `test/ui/scenario-codex-follow.js`, `test/ui/scenario-codex-live.js`, `test/ui/scenario-merge.js` (all LIVE). The normal run replays recorded Codex output.
