# As the owner, I expect my first click to work wherever the keyboard was, and shortcuts to act only on the agent on screen.

**Steps:**
1. With the keyboard somewhere else, click once on the composer's agent chip, the chat's More button, the Follow/Diffs switch, a tile's pin, or the list's search.
2. With agent A on screen and agents A and B both waiting, press ⌥⌘Y.
3. With no agent on screen, press ⌥⌘Y or run Stop from the command palette.

**Expected:**
- One click does the job.
- ⌥⌘Y answers only agent A.
- With no agent on screen, Overseer asks which agent first and does nothing until one is picked.

**Covered by:** Covered. `test/ui/scenario-first-click.js` (real clicks after moving the keyboard away); `test/ui/scenario-keys-on-screen.js` (real ⌥⌘Y and ⌥⌘J).
