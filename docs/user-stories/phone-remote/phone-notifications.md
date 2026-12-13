# As the owner, I get a phone notification when an agent needs me, and can tap Allow on it.

**Steps:**
1. Allow notifications on the phone. An agent asks for permission while I'm away from the Mac. Tap the notification or its Allow.

**Expected:**
- A notification within 5 seconds, such as "Claude · shop-api — Needs your permission", with no private text unless I turned it on.
- Tapping opens that agent. Allow unblocks it.
- None for an agent I'm looking at on the Mac.

**Covered by:** Partly — the daemon's sending is checked with notifications written to a folder instead of Apple's service. Real delivery and tapping need a device. `daemon/tests/phone_methods.rs::ac129_needs_you_notifications_you_can_switch`; `test/ui/scenario-phone-access.js`; `phone/src/notifications/__tests__/routing.test.tsx`.
