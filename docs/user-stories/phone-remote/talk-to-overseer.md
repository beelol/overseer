# As the owner, I continue my conversation with Overseer from the phone.

**Steps:**
1. Open the phone app on Overseer. Send a message, answer a proposal, and change Overseer's permission mode.

**Expected:**
- It is the same conversation as on the Mac, and my message is recorded once, from the phone.
- A mode change on the phone shows on the Mac, and the other way round.

**Covered by:** Partly — the daemon side is checked with a stand-in phone. No test checks that the Mac's chat shows the phone's message; the phone screen is checked only against a fake Mac. `daemon/tests/phone_methods.rs::ac128_the_phone_continues_overseers_daemon_owned_conversation`; `phone/src/screens/__tests__/OverseerScreen.test.tsx`.
