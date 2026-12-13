# As the owner, I speak requests: start work, follow an agent, redirect it or stop it.

**Steps:**
1. With Voice Mode on, say "Overseer, someone should write the notes."
2. Say "Follow the notes agent.", "Tell the notes agent to keep it short.", "Stop the notes agent."

**Expected:**
- Each request becomes a card with my words and the exact text the agent got.
- An agent starts, Follow shows it, the redirect stops its turn and sends my words as its next turn, and Stop interrupts it.
- A permission answered by voice can be cancelled for a moment.

**Covered by:** Partly — the test queues the message until the turn ends instead of stopping the turn (AC-188). `test/ui/scenario-zero-friction.js`; `test/ui/scenario-voice.js`; `test/ui/scenario-one-view.js`; `daemon/tests/voice.rs`.
