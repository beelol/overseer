# As the owner, I switch a mod on for my agents, for Overseer, or for one repository or one agent.

**Steps:**
1. Click a mod's switch. Then open the row and use the switches under "Where it applies".

**Expected:**
- The row switch turns the mod on for all agents, and the row reads "On: All agents".
- Overseer has its own switch, separate from the agents'.
- Turning it off mid-turn changes only the next turn and shows "Pending next turn".
- Two clashing style mods can't both be on, and the app says so.

**Covered by:** Partly — the app offers only the Agents and Overseer switches. The form for one repository or one agent exists in the code (`bindingForm` in `extension/media/mods-panel.js`) but nothing opens it, so those choices are checked only in the daemon. `test/ui/scenario-mods.js`; `test/ui/scenario-clear-prose.js`; `daemon/tests/mods_bindings.rs`.
