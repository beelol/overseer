# As the owner, I see in every account picker why an account can't be chosen.

**Steps:**
1. Turn Work off and sign one account out.
2. Open New Agent's account picker, an agent's account picker and the "Use" menu.

**Expected:**
- Work's accounts are dimmed with "Work is off", and choosing one does nothing.
- The agent's picker lists every account; the ones it can't use are disabled with "Turned off" or "Not signed in". (Undecided: current behaviour)
- An open picker redraws when something changes elsewhere. (Undecided: current behaviour)

**Covered by:** Covered. `test/ui/scenario-standalone-account-groups-flows.js`; `test/ui/scenario-standalone-account-groups-use.js`; `test/ui/scenario-account-groups-layout.js`.
