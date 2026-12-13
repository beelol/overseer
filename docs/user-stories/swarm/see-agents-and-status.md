# As the owner, I see each swarm as a named folder in the agents list.

**Steps:**
1. Open the swarm in the agents list.

**Expected:**
- The swarm shows its name and job count. Inside are the director, the workers and the jobs, a page at a time.
- Capacity explains blocked or reduced work. A rename and a restart keep the folder.

**Covered by:** Covered. `test/ui/scenario-swarm-status.js`; `test/ui/scenario-swarm-hierarchy.js`; `test/ui/scenario-swarm-scale.js`. The swarms are planned through the daemon.
