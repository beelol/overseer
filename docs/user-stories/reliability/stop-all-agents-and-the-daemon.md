# As the owner, I choose Stop Agents and Daemon… to stop everything at once.

**Steps:**
1. Choose Stop Agents and Daemon… from the agents list's menu and confirm. (Undecided: current behaviour)

**Expected:**
- The confirmation says how many agents are running. (Undecided: current behaviour)
- After confirming, every agent stops, the daemon exits, and nothing is left running.

**Covered by:** Partly — no app test confirms the dialog and checks that agents stop; the app test reads the dialog and cancels. `test/ui/scenario-swarm-native-start.js`; `daemon/tests/protocol.rs::ac45_stop_all_interrupts_runs_forces_stragglers_and_exits_the_daemon`.
