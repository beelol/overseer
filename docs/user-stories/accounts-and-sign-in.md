# Accounts and sign-in

9 stories: 7 Covered, 2 Partly.

### Add a Claude Code or Codex account and sign in
**As the owner, I** add another Claude Code or Codex account and sign in without leaving Overseer.
**Steps:**
1. In Accounts, choose Add account and pick Anthropic or OpenAI.
2. Type a label, for example "Work ChatGPT".
3. Press Sign In and finish in the browser (for Codex, by browser or by device code).
**Expected:**
- Add account lists four tools, one line each. A tool that is not installed says "not installed".
- One small window opens, "Sign in to Work ChatGPT · Codex". The main window does not change, and a second sign-in opens no second window.
- The row says "Signing in…", then shows the plan and the shortened email. The window closes by itself.
- Closing the window by hand leaves "Not signed in". A failed sign-in says so plainly, with Try again.

**Covered by:** Covered. `test/ui/scenario-accounts.js` (adds and signs in a Codex and a Claude account); `test/ui/scenario-standalone-sign-in-window.js` (the window, closing by hand, failure, device code).

### Add an Antigravity account with Google's code
**As the owner, I** add another Antigravity account by signing in with Google.
**Steps:**
1. Open the agent menu and choose Add account… under Antigravity. Type a label and press Sign In.
2. Paste the code from Google's page into the sign-in window.
**Expected:**
- Google's page opens in the browser, and "Open the page again" reopens it.
- The sign-in window asks for "Code from Google" in one field.
- After the code, the window closes, and both Antigravity accounts show as signed in and are offered in the agent menu.

**Covered by:** Covered. `test/ui/scenario-standalone-antigravity.js`; `test/ui/scenario-standalone-sign-in-window.js` (the Antigravity step). A real Google sign-in is only in the LIVE `test/ui/scenario-standalone-antigravity-live.js`.

### Add a local-models account (OpenCode)
**As the owner, I** add an OpenCode account for local models.
**Steps:**
1. Add account → Local models · OpenCode, and type a label.
**Expected:**
- The account is made with nothing to sign in to, and Overseer says where its OpenCode settings folder is.
- New Agent offers it for OpenCode.

**Covered by:** Partly — the test adds the account only when an `opencode` program is installed on the Mac; otherwise the step cannot pass. The message about the settings folder is not checked. `test/ui/scenario-main.js`.

### This computer's own sign-in is named by its account
**As the owner, I** see the Claude Code and Codex sign-ins already on this Mac, named by their own account.
**Steps:**
1. Open Overseer on a Mac where Claude Code is signed in and Codex is not.
2. Start an agent on that sign-in and look at its chat header, account switcher and usage-limit card.
**Expected:**
- The Claude row is named by its shortened email. The Codex row reads "ChatGPT" and "Not signed in". Both tooltips say "This computer's sign-in".
- The agent's header, switcher and limit card use the same name.
- Nothing says "Mac's default login".

**Covered by:** Covered. `test/ui/scenario-standalone-sign-in-names.js` (Dark and Light); `test/ui/scenario-accounts.js` (only this sign-in follows the desktop app's account); `daemon/tests/account_shown.rs::ac235_the_default_login_and_a_named_account_show_provider_plan_and_shortened_email`.

### Every account has a label and the same row shape
**As the owner, I** give each account a short label and see every account drawn the same way.
**Steps:**
1. Add an account and leave the label empty.
2. Rename an account from its row menu.
3. Look at Accounts.
**Expected:**
- An empty label is refused with "A label is required".
- A new label stays, even after Overseer reads the account again.
- Each row shows the label, an outlined plan chip and the email in gray, with usage on the line below.

**Covered by:** Partly — no test uses the row's Rename Account… menu item; renaming is done only through the daemon. `test/ui/scenario-standalone-account-labels.js` (empty label refused, row shape); `test/ui/scenario-standalone-account-groups-flows.js`; `daemon/tests/account_shown.rs::every_account_has_a_label_this_computers_sign_in_too`.

### See a signed-out account and sign it back in
**As the owner, I** can tell at a glance which accounts are signed out, and sign one back in.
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

### Remove an account
**As the owner, I** remove an account I no longer use, including this computer's own sign-in.
**Steps:**
1. Open the account's row menu → Remove Account…, and confirm.
2. Later, add this computer's sign-in back from Add account.
**Expected:**
- Overseer asks first. For this computer's sign-in it says the tool's own login stays.
- The account leaves Accounts and New Agent. Overseer keeps nothing about it. Other accounts are untouched.
- Add account offers "This computer's sign-in", which brings it back under its own name.

**Covered by:** Covered. `test/ui/scenario-accounts.js`; `test/ui/scenario-remove-computer-sign-in.js`; `daemon/tests/account_remove.rs::a_removed_account_leaves_nothing_about_it_in_overseers_data`.

### See each account's usage
**As the owner, I** see how much of each account's usage limits is used.
**Steps:**
1. Run agents on a few accounts and look at Accounts.
2. Start a new agent on an account that is close to its limit.
**Expected:**
- Under each account, small chips such as "5 hours 2%" and "week 6%", exactly as the tool reported. "Usage not reported" when nothing came yet.
- A chip near its limit is in the waiting colour.
- Starting on an account near its limit warns, with the reset time, and offers another account.
- Each turn shows its tokens and cost.

**Covered by:** Covered. `test/ui/scenario-standalone-account-usage.js` (chips match recorded Claude Code and Codex reports); `test/ui/scenario-usage.js` (the warning, turn tokens and cost).

### See which account each agent uses
**As the owner, I** always see which account an agent runs on.
**Steps:**
1. Start agents on different accounts. Look at the agents list, the Agent view, the Agent grid and the composer.
**Expected:**
- Each shows the tool, plan and shortened email, for example "Claude Max · dev…@work.example".
- The account line stays in the same place on every tab.
- The full email is never shown.

**Covered by:** Covered. `test/ui/scenario-account-shown.js`; `daemon/tests/account_shown.rs`.
