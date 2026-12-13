# As the owner, I pop Overseer's chat out, send it back, or restart, and the conversation is still there.

**Steps:**
1. Talk to Overseer, click Pop out, then Send back.
2. Quit and reopen the app.

**Expected:**
- The popped-out window shows the same messages, scrolled to the latest. (Undecided: current behaviour)
- After a restart, the whole conversation is on screen.

**Covered by:** Partly — after quitting and reopening the app, the test checks that the window comes back but not that the messages do. A daemon restart is checked. `test/ui/scenario-standalone-popout-history.js`; `test/ui/scenario-owner-chat-controls.js` (daemon restart); `test/ui/scenario-standalone-popout-restart.js`; `daemon/tests/overseer.rs::ac181_restart_keeps_the_conversation_and_never_repeats_an_action`.
