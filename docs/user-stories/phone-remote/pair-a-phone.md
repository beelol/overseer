# As the owner, I pair my phone by scanning a code and approving it on the Mac.

**Steps:**
1. In Overseer's chat, open More options (…) → Phone Access… → Pair a Phone….
2. Scan the code in Overseer Remote and keep the phone's name.
3. On the Mac, click Pair.

**Expected:**
- The window shows a code that works once and expires after two minutes, with New code. (Undecided: current behaviour)
- Nothing pairs until I click Pair. Don't Pair pairs nothing.
- Then the phone is listed as connected, with Full control.

**Covered by:** Partly — the Mac's side is checked in the real app, with a stand-in phone. The phone app's pairing screen is checked only against a fake Mac. The test turns phone access on for the local network from the command palette; the owner's app uses Tailscale by default, and no test presses "Turn On and Pair". `test/ui/scenario-phone-access.js`; `test/ui/scenario-phone-tailnet-approval.js`; `daemon/tests/gateway.rs::ac117_pairing_needs_the_mac`; `phone/src/screens/__tests__/PairScreen.test.tsx`.
