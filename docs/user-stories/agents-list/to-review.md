# As the owner, I see which finished agents I haven't reviewed, and the mark goes when I open one.

**Steps:**
1. Three agents finish. Look under Needs you, and click one agent in To review.

**Expected:**
- "To review" sits right under Needs you, with its number, failed first, then the newest.
- Each repository row says how many of its agents are left to review.
- Clicking a row opens that agent and clears only its mark. When none are left, the group goes away.
- Opening a child agent keeps its parent's mark. Opening the Agent grid marks nothing reviewed.

**Covered by:** Covered. `test/ui/scenario-review-at-top.js`; `test/ui/scenario-review-marks.js`; `test/ui/scenario-child-review-mark.js`.
