# As the owner, I start a swarm on a backlog, on the accounts I allow.

**Steps:**
1. In the agents list, choose Start Swarm….
2. Pick whether it may change code, the backlog and the accounts, and confirm.

**Expected:**
- The confirmation reads back the scope, the backlog size and only the chosen accounts.
- Cancelling makes nothing. Confirmed, one director and its workers start on the chosen accounts only.
- Closing and reopening the app keeps one director, with no duplicates.

**Covered by:** Covered. `test/ui/scenario-swarm-native-start.js`; `test/ui/scenario-swarm-account-start.js`; `daemon/tests/swarm_start.rs`.
