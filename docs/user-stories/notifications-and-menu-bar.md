# Notifications and the menu bar

4 stories: 1 Covered, 3 Partly.

### A Mac notification when an agent needs me, finishes or fails
**As the owner, I** hear about it when Overseer is not in front, and not when I'm looking at it.
**Steps:**
1. Switch to another app. One agent asks for permission, one finishes, one fails.
**Expected:**
- One notification each, naming the agent and repository, for example "Needs your permission to use Write · shop-api". No repeats.
- None while Overseer is in front.
- Settings can turn off each kind.

**Covered by:** Partly — no test shows a real macOS notification; a log stands in for it, and leaving the app is simulated. The per-kind settings are checked only in the daemon. `daemon/tests/notices.rs`; `test/ui/scenario-notify-agents.js`; `test/ui/scenario-review-at-top.js`.

### Click a notification to open that agent
**As the owner, I** click a notification and land on that agent's chat.
**Steps:**
1. Click the notification for a failed agent.
**Expected:**
- Overseer opens that agent's chat, with no "Allow … to open this link?" question.
- Overseer's chat and its draft stay as they were.

**Covered by:** Partly — no test clicks a real notification; the tests open the same link directly. `test/ui/scenario-notify-agents.js`; `test/ui/scenario-notify.js`.

### What an agent needs shows inside its chat, not as a pop-up
**As the owner, I** see what an agent needs inside its own chat, never as a stray pop-up.
**Steps:**
1. An agent asks for permission while I'm in Overseer's chat. Open its chat and click Allow once.
**Expected:**
- No pop-up appears.
- The request is a card in the agent's chat with Allow once and Deny, styled like the other cards.
- Answering it lets the agent finish.

**Covered by:** Covered. `test/ui/scenario-notify-agents.js`; `test/ui/scenario-standalone-notices.js`.

### Overseer in the Mac's menu bar
**As the owner, I** see and answer what waits on me from the menu bar, without opening the window.
**Steps:**
1. Click Overseer in the menu bar. Press Allow once or Deny on a waiting request, and pick an agent under To review.
2. Stop the daemon and click the item again.
**Expected:**
- A summary such as "3 working · 1 to review", then Needs you, To review and the repositories.
- The answers reach the agent. Picking an agent opens Overseer at it.
- With the daemon stopped, the item says so and Start Overseer brings it back.

**Covered by:** Partly — the normal run checks only what the daemon gives the menu and the answers it takes. The real menu is checked only by ON SCREEN tests, which the normal run skips. `daemon/tests/menubar.rs`; `test/ui/scenario-menubar.js` and `test/ui/scenario-menubar-review.js` (ON SCREEN).
