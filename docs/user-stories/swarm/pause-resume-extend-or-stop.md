# As the owner, I control a running swarm from its row.

**Steps:**
1. Right-click the swarm and choose Pause, Resume, Extend Swarm Deadline…, Turn Swarm Off or Stop Swarm….

**Expected:**
- Pause and Stop are acknowledged within 2 seconds. Stop asks first, then cancels the queued work. (Undecided: current behaviour)

**Covered by:** Covered. `test/ui/scenario-swarm-status.js`; `daemon/tests/swarm_control.rs`.
