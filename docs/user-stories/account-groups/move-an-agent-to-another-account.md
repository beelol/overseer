# As the owner, I move an agent to another account from its account picker.

**Steps:**
1. Open the agent's account line and untick its account, or tick an account in another group.

**Expected:**
- It says the agent moves at its next turn.
- The next turn runs on the chosen account in the same conversation. A card says "Switched this agent to … (was …): you moved it".

**Covered by:** Covered. `test/ui/scenario-standalone-account-groups-flows.js`; `test/ui/scenario-standalone-account-groups-use.js`; `daemon/tests/account_groups.rs::unticking_an_agents_account_moves_it_at_its_next_turn_and_the_last_one_stays`.
