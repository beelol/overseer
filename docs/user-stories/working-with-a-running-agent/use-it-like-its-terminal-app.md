# As the owner, I use "/" commands, models, images and file mentions in an agent's reply box, as I would in Claude Code or Codex.

**Steps:**
1. Type "/", pick a command, and send.
2. Pick a model, an effort or a permission mode for this message.
3. Paste an image, type "@READ" and pick README.md, and send.
4. Press Up in the empty box.

**Expected:**
- "/" lists the tool's commands, and the message reaches the tool exactly as typed.
- The model, effort and mode apply to that message.
- The image and the file reach the agent. Up brings back my last message.
- The chat shows how full the context is.

**Covered by:** Partly — checked for Claude Code only. For Codex, nothing checks that a model, effort, image or file mention reaches it. `test/ui/scenario-slash-menu.js`; `test/ui/scenario-chat-models.js`; `test/ui/scenario-parity.js`; `test/ui/scenario-standalone-reply-box.js`.
