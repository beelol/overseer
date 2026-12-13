# As the owner, I narrow or restore a running swarm's accounts and see what each has left.

**Steps:**
1. Choose Change Swarm Accounts… on the swarm and remove or restore an account. Look at Capacity. (Undecided: current behaviour)

**Expected:**
- Only the accounts I first chose are offered. Removing one stops new use but keeps running workers. (Undecided: current behaviour)
- Capacity names each account and says which usage is measured and which is a guess.

**Covered by:** Covered. `test/ui/scenario-swarm-native-start.js`; `test/ui/scenario-swarm-allowance.js`; `test/ui/scenario-swarm-worktrees.js`; `daemon/tests/swarm_account_selection.rs`.
