# As the owner, I stop an agent and decide what happens to the messages waiting for it.

**Steps:**
1. In the agent's reply box, press Esc while it works.
2. On an agent with two queued messages, press Stop.
3. Use Send queued, Remove on one message, or Clear.

**Expected:**
- Esc stops the agent and keeps what I typed. With nothing running, Esc does nothing. (Undecided: current behaviour)
- After Stop, nothing queued is sent. The chat shows "Queue paused" with both messages in order.
- Send queued sends them in order. Remove takes out one. Clear sends nothing.

**Covered by:** Covered. `test/ui/scenario-standalone-esc-stops.js`; `test/ui/scenario-queue-pause.js`; `daemon/tests/queue_pause.rs`. Checked with Claude Code only.
