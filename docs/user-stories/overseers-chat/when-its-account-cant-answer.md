# As the owner, I am told plainly when Overseer's account can't answer, and Overseer moves to another account when allowed.

**Steps:**
1. Overseer's account is signed out, or out of usage. Send Overseer a message.

**Expected:**
- With Continuity off: "Overseer couldn't answer: your Claude account … is signed out." with Sign in, and Retry on my message. (Undecided: current behaviour)
- With no account available: "Overseer can't answer: no account is available.", with the reason for each account.
- With another allowed account: Overseer moves its chat there, says so, and answers with the conversation so far.

**Covered by:** Partly — the app test uses a signed-out account only. Running out of usage is checked only in the daemon. `test/ui/scenario-standalone-overseer-chat-notices.js`; `test/ui/scenario-owner-chat-controls.js`; `daemon/tests/overseer_chat_continuity.rs::out_of_usage_moves_the_chat_like_a_sign_out`.
