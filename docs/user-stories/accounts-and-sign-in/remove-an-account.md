# As the owner, I remove an account I no longer use, including this computer's own sign-in.

**Steps:**
1. Open the account's row menu → Remove Account…, and confirm.
2. Later, add this computer's sign-in back from Add account.

**Expected:**
- Overseer asks first. For this computer's sign-in it says the tool's own login stays.
- The account leaves Accounts and New Agent. Overseer deletes what it stored about it, keeping only what stops it from being re-created. Other accounts are untouched.
- Add account offers "This computer's sign-in", which brings it back under its own name. (Undecided: current behaviour)

**Covered by:** Covered. `test/ui/scenario-accounts.js`; `test/ui/scenario-remove-computer-sign-in.js`; `daemon/tests/account_remove.rs::a_removed_account_leaves_nothing_about_it_in_overseers_data`.
