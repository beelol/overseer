# As the owner, I see how much of each account's usage limits is used.

**Steps:**
1. Run agents on a few accounts and look at Accounts.
2. Start a new agent on an account that is close to its limit.

**Expected:**
- Under each account, small chips such as "5 hours 2%" and "week 6%", exactly as the tool reported. "Usage not reported" when nothing came yet. (Undecided: current behaviour)
- A chip near its limit is in the waiting colour. (Undecided: current behaviour)
- Starting on an account near its limit warns, with the reset time, and offers another account.
- Each turn shows its tokens and cost.

**Covered by:** Covered. `test/ui/scenario-standalone-account-usage.js` (chips match recorded Claude Code and Codex reports); `test/ui/scenario-usage.js` (the warning, turn tokens and cost).
