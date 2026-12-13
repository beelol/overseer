# As the owner, I keep my agent working when its account runs out of usage.

**Steps:**
1. With Continuity on, an agent on account Work A reaches its usage limit.

**Expected:**
- Overseer sends the next turn to another allowed account of the same tool (Work B), in the same conversation. It never picks an account that is off.
- The chat shows one card: "Switched this agent to Work · B (was Work · A): its account reached its usage limit". The header names the new account.
- After A's limit resets, the agent stays on B.
- If the account is signed out instead, the same move happens.

**Covered by:** Partly — tested for Claude Code and Codex only; Antigravity and OpenCode limits are not tested. The move after a sign-out is checked only in the daemon. `test/ui/scenario-standalone-limit-replies.js` (each tool's exact recorded limit reply); `test/ui/scenario-standalone-account-groups-flows.js` (the card and header); `test/ui/scenario-standalone-continuity-way-back.js` (stays on B); `daemon/tests/limit_replies.rs`; `daemon/tests/handoff.rs::ac295_each_usage_limit_moves_to_whichever_allowed_account_is_available_never_to_one_still_at_its_limit`.
