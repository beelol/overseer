# As the owner, I open the phone app and see all my agents the way the Mac lists them.

**Steps:**
1. Open the phone app and tap Agents. Use the filters or search.

**Expected:**
- Every agent, grouped by repository, with the ones that need me first.
- Each row names its account. Changes on the Mac show without a refresh.
- When the Mac can't be reached, the last list stays, marked with its age.

**Covered by:** Partly — the phone's list is compared with the Mac's and drawn against a fake Mac; no test opens it against a real daemon. The comparison is with the old VS Code side bar's code. `phone/model/test/agents-parity.test.ts`; `phone/src/screens/__tests__/AgentsScreen.test.tsx`; `daemon/tests/gateway.rs`.
