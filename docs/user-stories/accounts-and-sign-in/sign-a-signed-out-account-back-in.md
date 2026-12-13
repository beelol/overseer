# As the owner, I can tell at a glance which accounts are signed out, and sign one back in.

**Steps:**
1. Choose Sign Out on an account, or let its sign-in expire.
2. Send an agent on it a message.
3. Press "Sign in again" in its chat.

**Expected:**
- The row reads "Not signed in" with no leftover email. Its menu offers Sign In.
- New Agent shows the account as unavailable with "Sign in first".
- The turn fails with a plain "sign-in expired" message and a "Sign in again" button. After signing in, the next message works.
- Only that account changes.

**Covered by:** Covered. `test/ui/scenario-standalone-signed-out-label.js`; `test/ui/scenario-signin.js`; `test/ui/scenario-accounts.js` (Sign Out from the menu); `daemon/tests/account_shown.rs::an_expired_claude_sign_in_reads_not_signed_in_and_is_not_picked`.
