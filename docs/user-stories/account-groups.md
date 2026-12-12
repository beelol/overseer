# Account groups

6 stories: 4 Covered, 2 Partly.

### Sort accounts into groups such as Personal and Work
**As the owner, I** put my accounts into groups such as Personal and Work.
**Steps:**
1. Add a group "Work". Add an account from Work's "Add account" row.
2. Move an account with Move to Group… or by dragging it onto a group. Rename and delete an empty group.
**Expected:**
- With only Personal, no group row and no "Use" chip show.
- Groups are listed with Personal first and "Add group" last. Under each group are its tools, then "Add account".
- An account lands in the group it was added from. A group with accounts cannot be deleted.
- Agent labels carry their group, for example "Work · …".

**Covered by:** Covered. `test/ui/scenario-standalone-account-groups.js`; `test/ui/scenario-account-groups-layout.js`; `test/ui/scenario-standalone-account-groups-flows.js`; `daemon/tests/account_groups.rs`.

### Turn a group or one account off and on
**As the owner, I** turn a whole group, or one account, off and on with one click.
**Steps:**
1. Click "Work" in the group switch, or untick an account in Accounts.
2. Restart Overseer.
3. Turn it back on.
**Expected:**
- The switch reads "Personal · Work off". Work's accounts dim with "Work is off".
- Nothing starts on an account that is off, and Overseer reads nothing from it in the background.
- It stays off after a restart. A switch made on the phone shows on the Mac at once.
- Turned back on, its accounts are usable at once.

**Covered by:** Partly — no app test turns a group back on; every test does that through the daemon. `test/ui/scenario-standalone-account-groups.js` (off by click, restart); `test/ui/scenario-standalone-account-groups-use.js`; `test/ui/scenario-standalone-account-groups-flows.js` (the phone's switch); `daemon/tests/account_groups.rs::ac312_ac324_a_group_or_an_account_that_is_off_refuses_a_new_task_and_starts_nothing`, `::ac324_no_background_read_runs_on_an_account_that_is_off`.

### Pickers say why an account can't be used
**As the owner, I** see in every account picker why an account can't be chosen.
**Steps:**
1. Turn Work off and sign one account out.
2. Open New Agent's account picker, an agent's account picker and the "Use" menu.
**Expected:**
- Work's accounts are dimmed with "Work is off", and choosing one does nothing.
- The agent's picker lists every account; the ones it can't use are disabled with "Turned off", "Not signed in" or "This agent's account".
- An open picker redraws when something changes elsewhere.

**Covered by:** Covered. `test/ui/scenario-standalone-account-groups-flows.js`; `test/ui/scenario-standalone-account-groups-use.js`; `test/ui/scenario-account-groups-layout.js`.

### No usable account is explained before I start
**As the owner, I** am told before I start an agent that no account can run it, and how to fix it.
**Steps:**
1. Put every Codex account in Work and turn Work off.
2. Pick Codex in New Agent.
**Expected:**
- New Agent says "Every Codex account is in a group that is off (Work). Turn one on to start." with a link that opens Accounts.
- With no account at all for that tool, it says "Add an account for this agent." with Add account.

**Covered by:** Partly — the "no account at all" message is not checked. `test/ui/scenario-standalone-account-groups-flows.js` (Codex, group off); `test/ui/scenario-standalone-account-groups-use.js` (Claude Code, group off).

### Choose which groups Overseer may use
**As the owner, I** choose with the "Use" chip which groups Overseer may start new agents in.
**Steps:**
1. With two or more groups, open the "Use" chip under Overseer's chat and tick or untick groups.
2. Ask Overseer to start an agent.
**Expected:**
- The chip appears only once there is more than one group. It reads "Any account" when every group is ticked. A group that is off can't be ticked.
- Overseer starts new agents only in ticked groups. Agents already running stay where they are.
- The choice survives a restart.

**Covered by:** Covered. `test/ui/scenario-account-groups-layout.js` and `test/ui/scenario-standalone-account-groups-use.js` (the chip and its saved choice); `daemon/tests/account_groups.rs::ac321_the_use_chip_chooses_where_a_task_starts_and_nothing_more` (where Overseer starts agents).

### Move an agent to another account myself
**As the owner, I** move an agent to another account from its account picker.
**Steps:**
1. Open the agent's account line and untick its account, or tick an account in another group.
**Expected:**
- It says the agent moves at its next turn.
- The next turn runs on the chosen account in the same conversation. A card says "Switched this agent to … (was …): you moved it".

**Covered by:** Covered. `test/ui/scenario-standalone-account-groups-flows.js`; `test/ui/scenario-standalone-account-groups-use.js`; `daemon/tests/account_groups.rs::unticking_an_agents_account_moves_it_at_its_next_turn_and_the_last_one_stays`.
