# As the owner, I get Overseer's verdict on finished work and a proposed next step.

**Steps:**
1. Let an agent finish. Read Overseer's card and click Yes on its proposal.

**Expected:**
- Passing work: "… did it", citing the test output, with a merge proposed.
- Failing work: "… is not done yet", citing the failure, with a fix message proposed. (Undecided: current behaviour)
- Nothing is merged or sent without my Yes. If I merge it myself, the proposal closes as "Done already". (Undecided: current behaviour)

**Covered by:** Partly — the verdicts and the Yes are checked only in the daemon. The app test only shows a merge proposal (made through the daemon) closing as "Done already". `daemon/tests/overseer_brain.rs::ac238_overseer_checks_finished_work_and_offers_the_next_step`; `test/ui/scenario-quiet-overseer.js`.
