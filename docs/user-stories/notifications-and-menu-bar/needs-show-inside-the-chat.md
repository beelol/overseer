# As the owner, I see what an agent needs inside its own chat, never as a stray pop-up.

**Steps:**
1. An agent asks for permission while I'm in Overseer's chat. Open its chat and click Allow once.

**Expected:**
- No pop-up appears.
- The request is a card in the agent's chat with Allow once and Deny, styled like the other cards.
- Answering it lets the agent finish.

**Covered by:** Covered. `test/ui/scenario-notify-agents.js`; `test/ui/scenario-standalone-notices.js`.
