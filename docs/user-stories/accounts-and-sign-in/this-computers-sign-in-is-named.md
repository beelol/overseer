# As the owner, I see the Claude Code and Codex sign-ins already on this Mac, named by their own account.

**Steps:**
1. Open Overseer on a Mac where Claude Code is signed in and Codex is not.
2. Start an agent on that sign-in and look at its chat header, account switcher and usage-limit card.

**Expected:**
- The Claude row is named by its shortened email. The Codex row reads "ChatGPT" and "Not signed in". Both tooltips say "This computer's sign-in".
- The agent's header, switcher and limit card use the same name.
- Nothing says "Mac's default login".

**Covered by:** Covered. `test/ui/scenario-standalone-sign-in-names.js` (Dark and Light); `test/ui/scenario-accounts.js` (only this sign-in follows the desktop app's account); `daemon/tests/account_shown.rs::ac235_the_default_login_and_a_named_account_show_provider_plan_and_shortened_email`.
