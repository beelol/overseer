# As the owner, I have Overseer hold an agent so it starts no new turn, and release it later.

**Steps:**
1. Ask Overseer to hold an agent until something happens. Later, release it.

**Expected:**
- While held, the agent starts no turn. Queued messages wait.
- The list, its grid tile and its chat say it is held, and why.
- Released, the waiting message goes out. A restart keeps the hold.

**Covered by:** Partly — the hold is placed through the daemon, not by asking Overseer, and no app test releases it. `test/ui/scenario-oversight.js` (how a hold looks, in three themes); `daemon/tests/overseer.rs::ac187_holds_and_guardrails`.
