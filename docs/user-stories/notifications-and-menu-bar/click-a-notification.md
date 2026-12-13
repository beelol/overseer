# As the owner, I click a notification and land on that agent's chat.

**Steps:**
1. Click the notification for a failed agent.

**Expected:**
- Overseer opens that agent's chat, with no "Allow … to open this link?" question. (Undecided: current behaviour)
- Overseer's chat and its draft stay as they were.

**Covered by:** Partly — no test clicks a real notification; the tests open the same link directly. `test/ui/scenario-notify-agents.js`; `test/ui/scenario-notify.js`.
