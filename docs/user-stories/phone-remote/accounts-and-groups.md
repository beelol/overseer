# As the owner, I see my accounts and usage on the phone, and switch accounts or groups on or off.

**Steps:**
1. Open Accounts on the phone. Switch a group off, then on. Sign in a Codex account with a code.

**Expected:**
- The same groups, accounts, plans and usage as the Mac. A switch on either side shows on the other.
- A Claude account says "Sign in on the Mac". No login ever reaches the phone.

**Covered by:** Partly — the daemon side is checked with a stand-in phone; the screen only against a fake Mac. `daemon/tests/phone_methods.rs::ac127_everything_else_overseer_has`; `daemon/tests/account_groups.rs`; `phone/src/screens/__tests__/AccountsScreen.test.tsx`.
