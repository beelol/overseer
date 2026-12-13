# As the owner, I see every agent under its repository, with the agents it started nested under it.

**Steps:**
1. Start agents in shop-api and web-app. One of them starts child agents.
2. Look at the list on the left.

**Expected:**
- Each repository is a group with its agents under it. Children sit one level under their parent.
- Each row has a plain icon and a status mark: done and not reviewed, reviewed, needs you, failed, working.
- Arrow keys move through the rows and fold or open them.

**Covered by:** Covered. `test/ui/scenario-sidebar.js`; `test/ui/scenario-center.js`.
