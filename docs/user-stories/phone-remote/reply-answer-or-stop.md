# As the owner, I send a message, answer a permission request or stop an agent from my phone, and it happens exactly once.

**Steps:**
1. Open an agent, type a message and send it.
2. Tap Allow or Deny on a request.
3. Tap Stop.

**Expected:**
- The message goes once, even if the connection drops or the phone retries.
- If the Mac answered first, the phone shows that answer. Only one answer reaches the agent.
- The agent's chat on the Mac shows "Stopped from <phone name>". (Undecided: current behaviour)

**Covered by:** Partly — "exactly once" is checked in the daemon and in the phone's connection code against a fake Mac. The Mac shows a phone's Stop. The phone's own screens are checked only against a fake Mac. `daemon/tests/gateway.rs::ac122_a_request_sent_again_acts_once`, `::ac125_two_surfaces_answering_one_request_give_one_answer`; `test/ui/scenario-phone-access.js`; `phone/core/test/client-exactly-once.test.ts`; `phone/src/screens/__tests__/ConversationComposer.test.tsx`.
