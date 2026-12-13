# As the owner, I control a running swarm from its row.

**Steps:**
1. Right-click the swarm and choose Pause, Resume, Extend Swarm Deadline…, Turn Swarm Off or Stop Swarm….

**Expected:**
- Pause and Resume take effect within 2 seconds. Extend adds 30 minutes. Stop asks first, then cancels the queued work.

**Covered by:** Covered. `test/ui/scenario-swarm-status.js`; `daemon/tests/swarm_control.rs`.
