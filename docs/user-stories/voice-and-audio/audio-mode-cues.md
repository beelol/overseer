# As the owner, I turn on Audio Mode so I hear when an agent starts, finishes or needs me.

**Steps:**
1. In the agents list's "…" menu, choose Audio Mode… and turn it on. (Undecided: current behaviour)
2. Let agents start, finish and ask for permission.

**Expected:**
- It is off on a new install.
- Each event plays its cue once. Two agents needing me at once make one cue.
- Cues still play with the app closed.

**Covered by:** Covered. `test/ui/scenario-audio.js`; `daemon/tests/audio.rs`.
