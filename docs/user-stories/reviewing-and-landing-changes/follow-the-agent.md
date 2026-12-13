# As the owner, I watch the Code tab open each file the agent edits, at the lines it changed.

**Steps:**
1. Open a working agent and click Code, with Follow on.

**Expected:**
- Code opens each edited file in order, with the changed lines in view, and ends on the last edit.
- Follow follows only the agent I opened.
- A tool that reports only files on disk says so.

**Covered by:** Covered. `test/ui/scenario-follow-fast.js` (12 fast edits); `test/ui/scenario-follow.js`; `test/ui/scenario-review.js`; `test/ui/scenario-follow-attribution.js`.
