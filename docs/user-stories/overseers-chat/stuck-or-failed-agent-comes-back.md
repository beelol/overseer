# As the owner, I am told plainly when an agent is in trouble, and fix it with one Yes.

**Steps:**
1. An agent hits its usage limit, fails, or stops making progress.
2. Read Overseer's card and click Yes on "Continue … on Work".

**Expected:**
- One card with a plain reason and no error codes anywhere.
- Yes moves the same agent to another account, in the same worktree, and it finishes.
- Overseer offers only accounts that can take the work now.

**Covered by:** Partly — only the usage-limit case is checked in the app. Failed and stuck agents are checked only in the daemon. `test/ui/scenario-trouble.js`; `daemon/tests/overseer_brain.rs::ac239_stuck_failed_and_limited_agents_come_back_to_overseer`; `daemon/tests/overseer_chat_starts.rs::a_trouble_card_offers_only_accounts_usable_now_and_follows_a_group_turned_on`.
