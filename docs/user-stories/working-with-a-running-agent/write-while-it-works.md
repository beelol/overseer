# As the owner, I write to an agent mid-turn: steer it, queue a message, or stop it and send.

**Steps:**
1. While it works, type and press Enter.
2. Or press Ctrl+Enter.
3. Or press ⌥Enter.

**Expected:**
- Enter sends the message into the running turn where the tool allows it. Otherwise it is queued and the chat says why.
- Ctrl+Enter queues it, shown as Queued, and sends it when the turn ends.
- ⌥Enter stops the turn and sends the message at once.

**Covered by:** Partly — no app test presses Enter while an agent works, though it is the normal way to steer; only the daemon is checked. `test/ui/scenario-parity.js` (queue and ⌥Enter, Claude Code); `daemon/tests/steer.rs` (Claude Code, Codex and OpenCode).
