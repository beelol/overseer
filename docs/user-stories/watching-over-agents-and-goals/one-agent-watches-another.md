# As the owner, I ask Overseer to have one agent watch another and report concerns.

**Steps:**
1. Ask Overseer to have Reviewer watch Docs build.
2. Reviewer raises a concern.

**Expected:**
- The list marks "watched" and "watching".
- The concern shows in the watcher's chat and as a card in Overseer's chat.

**Covered by:** Partly — the watch and the concern are made through the daemon; only how they look is checked. `test/ui/scenario-oversight.js`; `daemon/tests/overseer.rs::ac183_digest_carries_reports_check_ins_holds_guardrails_and_watches`.
