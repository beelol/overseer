# As the owner, I finish an agent's work from the phone.

**Steps:**
1. Open a finished agent → More → Merge back, Pull request or Clean up. (Undecided: current behaviour)

**Expected:**
- Merge back shows its plan first, then merges or cancels cleanly.
- Pull request pushes and opens the pull request with the Mac's GitHub sign-in.
- Clean up names files that would be lost and keeps them unless I confirm.

**Covered by:** Partly — the daemon side is checked with a stand-in phone; the screens only against a fake Mac. `daemon/tests/phone_methods.rs::ac127_everything_else_overseer_has`; `phone/src/screens/__tests__/MergeScreen.test.tsx`, `PullRequestScreen.test.tsx`.
