# As the owner, I pair my phone once and never pair it again.

**Steps:**
1. Close and reopen the phone app. Restart or update Overseer on the Mac. Turn phone access off and on.

**Expected:**
- The phone reconnects by itself, as the same device, with no code and no question.
- The Mac shows it as "last seen …" while away and "connected" when back.

**Covered by:** Partly — the daemon and the Mac's list are checked. The phone app's own reconnecting is checked only against a fake Mac. `daemon/tests/gateway.rs::ac141_a_phone_pairs_once`; `test/ui/scenario-phone-access.js`; `phone/core/test/client-pair-once.test.ts`.
