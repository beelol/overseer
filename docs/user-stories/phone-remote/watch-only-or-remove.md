# As the owner, I limit a phone to watching, or remove it, from the Mac.

**Steps:**
1. Open Phone Access on the Mac. On the phone's row choose Watch only, Rename… or Revoke…. (Undecided: current behaviour)

**Expected:**
- A watch-only phone still reads everything, but every change is refused, and it shows no buttons that change things. (Undecided: current behaviour)
- Revoke asks first, ends the phone's session at once, and its key never works again. The phone offers pairing again. (Undecided: current behaviour)

**Covered by:** Partly — the Mac side is checked in the real app with a stand-in phone. What the phone app shows is checked only against a fake Mac. `test/ui/scenario-phone-access.js` (section 7); `daemon/tests/gateway.rs::ac119_devices_scopes_and_revoking`; `phone/src/session/__tests__/session.test.ts`.
