# As the owner, I ask Overseer what my agents are doing and get one answer that matches reality.

**Steps:**
1. Press ⌥⌘O, type "What is everyone doing?" and press Enter. (Undecided: current behaviour)

**Expected:**
- On a fresh install, the box already talks to Overseer. There is nothing to pick first.
- Overseer answers with each agent and its status, and starts nothing.
- Overseer's own conversation is not listed as an agent.

**Covered by:** Covered. `test/ui/scenario-talk.js` (the answer matches the daemon's list of agents); `test/ui/scenario-home-overseer.js`; `test/ui/scenario-zero-friction.js`; `daemon/tests/overseer.rs::ac183_roster_equals_state_and_digests_stay_bounded_and_clean`.
