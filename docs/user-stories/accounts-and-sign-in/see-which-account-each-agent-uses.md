# As the owner, I always see which account an agent runs on.

**Steps:**
1. Start agents on different accounts. Look at the agents list, the Agent view, the Agent grid and the composer.

**Expected:**
- Each shows the tool, the account's label, its plan as an outlined chip and the shortened email in gray (for example dev…@work.example), with no " · " between them.
- The account line stays in the same place on every tab. (Undecided: current behaviour)
- The full email is never shown.

**Covered by:** Covered. `test/ui/scenario-account-shown.js`; `daemon/tests/account_shown.rs`.
