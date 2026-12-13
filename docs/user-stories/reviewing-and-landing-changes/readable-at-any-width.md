# As the owner, I read a review in a narrow or wide window, with the agent's chat beside it.

**Steps:**
1. Resize the window to 900, 1280 and 1600 px in Overseer Dark and Overseer Light.
2. Narrow the agent's chat beside the review to 640, 480 and 360 px.

**Expected:**
- Headers stay on one line, no button covers code, and nothing spills sideways.
- The chat stays readable and its reply box fits.

**Covered by:** Covered. `test/ui/scenario-review-width.js`; `test/ui/scenario-narrow-chat.js`.
