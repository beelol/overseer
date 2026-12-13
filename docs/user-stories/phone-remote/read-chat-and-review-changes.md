# As the owner, I open an agent on the phone to read its conversation and look at its changes.

**Steps:**
1. Tap an agent. Read the conversation. Tap Changes, open a file, and accept or reject a change.

**Expected:**
- The conversation matches the Mac's, and new output arrives live.
- Changes lists the files. Accept marks a change reviewed; Reject reverts it in the agent's worktree on the Mac.

**Covered by:** Partly — the daemon's review answers to a phone are checked, and the screens only against a fake Mac. `daemon/tests/phone_methods.rs::ac126_review_on_the_phone`; `phone/model/test/conversation-parity.test.ts`; `phone/src/screens/__tests__/ConversationScreen.test.tsx`, `ChangesScreen.test.tsx`.
