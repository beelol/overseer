# As the owner, I see what an agent wants to do, and allow or deny it.

**Steps:**
1. An agent in Ask first asks to run a command or write a file. Open its chat.
2. Press Allow once, Allow for this session or Deny, or type a reply.
3. Or press Shift+Tab to move the agent to Accept edits, or answer from its tile in the grid. (Undecided: current behaviour)

**Expected:**
- The card names the tool ("Claude Code asks to use Bash") and shows the whole command, or the file path. (Undecided: current behaviour)
- Allow for this session means the same tool is not asked again. An answered card shrinks to one line. (Undecided: current behaviour)
- A typed reply declines with my note as the reason.
- Codex requests are answered the same way.

**Covered by:** Covered. `test/ui/scenario-standalone-request-cards.js`; `test/ui/scenario-answer-waiting.js`; `test/ui/scenario-standalone-reply-box.js`; `test/ui/scenario-conversation.js` (Codex). A plan's "Approve the plan" and "Keep planning" buttons are shown but never pressed.
