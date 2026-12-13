# As the owner, I use "/" commands, models, images and file mentions in an agent's reply box, as I would in Claude Code or Codex.

**Steps:**
1. Type "/", pick a command, and send.
2. Pick a model, an effort or a permission mode for this message.
3. Paste an image, type "@READ" and pick README.md, and send.
4. Press Up in the empty box.

**Expected:**
- "/" lists the tool's commands, and the message reaches the tool exactly as typed. (Undecided: current behaviour)
- The model, effort and mode apply to that message.
- The image and the file reach the agent. Up brings back my last message. (Undecided: current behaviour)
- The chat shows how full the context is. (Undecided: current behaviour)

**Covered by:** Covered. `test/ui/scenario-standalone-running-agent.js` (Codex: "/" says Codex runs its / commands only in its own terminal, since its app server offers none, and the message reaches Codex as typed; a model and effort for one message, a pasted image and "@README.md" reach Codex's turn; Up recalls the last message; the context meter); `test/ui/scenario-slash-menu.js`; `test/ui/scenario-chat-models.js`; `test/ui/scenario-parity.js`; `test/ui/scenario-standalone-reply-box.js`.
