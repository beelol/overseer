# As the owner, I see in Overseer's chat when an agent finishes or is stopped, without asking.

**Steps:**
1. Let agents finish, and stop one.

**Expected:**
- Each one is reported once, as Overseer's own message, even before I've said anything to Overseer.
- Two agents that finish together are one message naming both.
- Nothing is reported twice, even across a restart.

**Covered by:** Covered. `test/ui/scenario-standalone-finish-reports.js`; `daemon/tests/finish_reports.rs`.
