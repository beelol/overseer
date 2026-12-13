# As the owner, I see in Overseer's chat when an agent Overseer started finishes or is stopped, without asking.

**Steps:**
1. Let agents finish, and stop one.

**Expected:**
- Each agent Overseer started is reported once, as Overseer's own message, even before I've said anything to Overseer. Agents I started myself are reported only when I ask.
- Two agents that finish together are one message naming both. (Undecided: current behaviour)
- Nothing is reported twice, even across a restart. (Undecided: current behaviour)

**Covered by:** Covered. `test/ui/scenario-standalone-finish-reports.js`; `daemon/tests/finish_reports.rs`.
