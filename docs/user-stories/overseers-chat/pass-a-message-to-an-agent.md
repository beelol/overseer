# As the owner, I ask Overseer to tell an agent something, and decide with Yes or No.

**Steps:**
1. Type "Tell API tests to add tests". Click Yes on "Send API tests: Please add tests." Another time, click No.

**Expected:**
- Yes: the agent gets the message as its next turn, marked "From Overseer".
- No: the card says Declined, and the agent gets nothing.

**Covered by:** Covered. `test/ui/scenario-talk.js`; `daemon/tests/overseer.rs::ac188_redirect_and_the_queue`.
