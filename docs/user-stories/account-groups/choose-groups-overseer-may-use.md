# As the owner, I choose with the "Use" chip which groups Overseer may start new agents in.

**Steps:**
1. With two or more groups, open the "Use" chip under Overseer's chat and tick or untick groups.
2. Ask Overseer to start an agent.

**Expected:**
- The chip appears only once there is more than one group. It reads "Any account" when every group is ticked. A group that is off can't be ticked. (Undecided: current behaviour)
- Overseer starts new agents only in ticked groups. Agents already running stay where they are.
- The choice survives a restart.

**Covered by:** Covered. `test/ui/scenario-account-groups-layout.js` and `test/ui/scenario-standalone-account-groups-use.js` (the chip and its saved choice); `daemon/tests/account_groups.rs::ac321_the_use_chip_chooses_where_a_task_starts_and_nothing_more` (where Overseer starts agents).
