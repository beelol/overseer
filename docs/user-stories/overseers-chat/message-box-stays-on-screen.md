# As the owner, I always see Overseer's message box, however long the conversation is.

**Steps:**
1. Have a conversation of 20 or more messages. Look at the chat at 1280×800 and 1440×900.

**Expected:**
- The message box is fully on screen at both sizes.

**Covered by:** Covered. `test/ui/scenario-home-input.js` (most of the 20 messages are written straight into storage, then the real app is measured).
