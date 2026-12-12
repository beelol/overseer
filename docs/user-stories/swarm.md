# Swarm

4 stories: 4 Covered.

Swarm runs one director agent and many workers on a backlog. Its setting is still labelled "Unfinished", but the app turns it on by default.

### Start a swarm
**As the owner, I** start a swarm on a backlog, on the accounts I allow.
**Steps:**
1. In the agents list, choose Start Swarm….
2. Pick whether it may change code, the backlog and the accounts, and confirm.
**Expected:**
- The confirmation reads back the scope, the backlog size and only the chosen accounts.
- Cancelling makes nothing. Confirmed, one director and its workers start on the chosen accounts only.
- Closing and reopening the app keeps one director, with no duplicates.

**Covered by:** Covered. `test/ui/scenario-swarm-native-start.js`; `test/ui/scenario-swarm-account-start.js`; `daemon/tests/swarm_start.rs`.

### See a swarm's agents and status
**As the owner, I** see each swarm as a named folder in the agents list.
**Steps:**
1. Open the swarm in the agents list.
**Expected:**
- The swarm shows its name and job count. Inside are the director, the workers and the jobs, a page at a time.
- Capacity explains blocked or reduced work. A rename and a restart keep the folder.

**Covered by:** Covered. `test/ui/scenario-swarm-status.js`; `test/ui/scenario-swarm-hierarchy.js`; `test/ui/scenario-swarm-scale.js`. The swarms are planned through the daemon.

### Pause, resume, extend or stop a swarm
**As the owner, I** control a running swarm from its row.
**Steps:**
1. Right-click the swarm and choose Pause, Resume, Extend Swarm Deadline…, Turn Swarm Off or Stop Swarm….
**Expected:**
- Pause and Resume take effect within 2 seconds. Extend adds 30 minutes. Stop asks first, then cancels the queued work.

**Covered by:** Covered. `test/ui/scenario-swarm-status.js`; `daemon/tests/swarm_control.rs`.

### Change which accounts a running swarm may use
**As the owner, I** narrow or restore a running swarm's accounts and see what each has left.
**Steps:**
1. Choose Change Swarm Accounts… on the swarm and remove or restore an account. Look at Capacity.
**Expected:**
- Only the accounts I first chose are offered. Removing one stops new use but keeps running workers.
- Capacity names each account and says which usage is measured and which is a guess.

**Covered by:** Covered. `test/ui/scenario-swarm-native-start.js`; `test/ui/scenario-swarm-allowance.js`; `test/ui/scenario-swarm-worktrees.js`; `daemon/tests/swarm_account_selection.rs`.
