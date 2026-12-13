# As the owner, I put my accounts into groups such as Personal and Work.

**Steps:**
1. Add a group "Work". Add an account from Work's "Add account" row.
2. Move an account with Move to Group… or by dragging it onto a group. Rename and delete an empty group.

**Expected:**
- With only Personal, no group row and no "Use" chip show. (Undecided: current behaviour)
- Groups are listed with Personal first and "Add group" last. Under each group are its tools, then "Add account".
- An account lands in the group it was added from. A group with accounts cannot be deleted.
- Agent labels carry their group, for example "Work · …".

**Covered by:** Covered. `test/ui/scenario-standalone-account-groups.js`; `test/ui/scenario-account-groups-layout.js`; `test/ui/scenario-standalone-account-groups-flows.js`; `daemon/tests/account_groups.rs`.
