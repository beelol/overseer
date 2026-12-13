# As the owner, I set Overseer to Ask first, Steer or Auto.

**Steps:**
1. In Overseer's message box, choose the level in the one setting that also sets every agent's permission mode.

**Expected:**
- At Auto, agents' waiting permissions are answered without me.
- At Steer, what I asked for goes out after a short pause in which I can cancel.
- At Ask first, everything waits for my yes.

**Covered by:** Partly — the switch and Auto answering permissions are checked in the app. Steer's pause and Ask first are checked only in the daemon. `test/ui/scenario-home.js`; `test/ui/scenario-standalone-owner-report.js`; `daemon/tests/overseer.rs::ac186_levels_decide_how_steer_actions_happen`.
