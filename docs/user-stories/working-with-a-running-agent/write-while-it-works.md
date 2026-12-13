# As the owner, I write to an agent mid-turn: steer it, queue a message, or stop it and send.

**Steps:**
1. While it works, type and press Enter.
2. Or press Ctrl+Enter.
3. Or press ⌥Enter.

**Expected:**
- Enter sends the message into the running turn where the tool allows it. Otherwise it is queued and the chat says why.
- Ctrl+Enter queues it, shown as Queued, and sends it when the turn ends.
- ⌥Enter stops the turn and sends the message at once.

**Covered by:** Covered. `test/ui/scenario-standalone-running-agent.js` (Enter, Ctrl+Enter and ⌥Enter pressed while Claude Code and Codex agents work, including a message Codex refuses mid-turn and a Claude Code version not checked for steering, each queued with the reason); `test/ui/scenario-parity.js`; `daemon/tests/steer.rs` (Claude Code, Codex and OpenCode).
