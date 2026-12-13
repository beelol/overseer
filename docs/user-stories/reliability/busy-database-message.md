# As the owner, I see a plain sentence when Overseer can't save its data for a moment, never database errors.

**Steps:**
1. While Overseer's database is busy, stop an agent whose chat is on screen and one whose chat is not.

**Expected:**
- The on-screen chat shows "Overseer could not read or save its own data just now. Try again in a moment." (Undecided: current behaviour)
- The other agent is named in the window's status line, with the same words. (Undecided: current behaviour)
- No "database is locked" text anywhere.

**Covered by:** Covered. `test/ui/scenario-storage-unavailable.js` (a real lock on the test daemon's database).
