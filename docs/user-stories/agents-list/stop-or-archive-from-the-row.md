# As the owner, I stop or put away an agent from its row, without hitting the wrong row.

**Steps:**
1. Point at a working agent's row and click Stop.
2. Point at a finished agent's row and click Archive, or press ⌘⌫. (Undecided: current behaviour)
3. Click again without moving the mouse.
4. Show the Archived group and click Restore.

**Expected:**
- A stopped agent moves to To review at once. An archived agent's row goes at once.
- The second click does nothing to the row that slid under the mouse. (Undecided: current behaviour)
- Restore puts the agent back under its repository.

**Covered by:** Covered. `test/ui/scenario-row-guard-stop.js`; `test/ui/scenario-row-guard-archive.js`; `test/ui/scenario-sidebar.js`.
