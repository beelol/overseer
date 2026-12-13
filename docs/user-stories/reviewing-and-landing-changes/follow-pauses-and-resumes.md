# As the owner, I scroll or pick a file, and Follow stops moving the view until I resume it.

**Steps:**
1. While following, scroll the Code view or pick a file.
2. Reload the app, then click Resume.

**Expected:**
- Follow pauses and keeps my file and place, even after a reload, and shows Resume.
- While paused, the view stays put as the agent keeps editing.
- Resume goes back to the agent's latest edit.

**Covered by:** Partly — no test checks that a paused Code view stays put while the agent keeps editing (the pause is tested after the agent has finished). Diffs staying put is checked. `test/ui/scenario-place.js`; `test/ui/scenario-follow.js`.
