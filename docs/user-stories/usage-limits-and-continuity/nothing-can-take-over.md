# As the owner, I see one clear card when my agent's account is out and no other account can continue it.

**Steps:**
1. An agent reaches its limit with Continuity off, or with every other account off.
2. Use the card: Show the exact error, Retry when it resets, or Continue on another account. (Conflict: owner to decide)

**Expected:**
- One "Usage limit reached" card with the reset time, for example "Resets at … (in 2h 5m)". (Undecided: current behaviour)
- The tool's own words stay folded until asked for. No error codes anywhere. (Conflict: owner to decide)
- Retry when it resets schedules a retry, with Cancel retry. (Undecided: current behaviour)
- Picking another account moves the same agent there, in the same worktree.

**Covered by:** Covered. `test/ui/scenario-rate-limit-card.js`; `test/ui/scenario-standalone-limit-replies.js`; `test/ui/scenario-standalone-account-groups-flows.js` (picking an account from the card); `daemon/tests/limit_replies.rs::codex_none_free_one_card_choices`, `::claude_code_none_free_one_card_choices`.
