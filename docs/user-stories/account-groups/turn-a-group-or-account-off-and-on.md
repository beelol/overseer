# As the owner, I turn a whole group, or one account, off and on with one click.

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
