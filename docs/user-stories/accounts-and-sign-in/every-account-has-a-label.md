# As the owner, I give each account a short label and see every account drawn the same way.

**Steps:**
1. Add an account and leave the label empty.
2. Rename an account from its row menu.
3. Look at Accounts.

**Expected:**
- An empty label is refused with "A label is required". (Undecided: current behaviour)
- A new label stays, even after Overseer reads the account again.
- Each row shows the label, an outlined plan chip and the email in gray, with usage on the line below. (Undecided: current behaviour)

**Covered by:** Covered. `test/ui/scenario-standalone-accounts-stories.js` (this computer's sign-in renamed through its row's Rename Account…, kept after a status re-read and a reload); `test/ui/scenario-standalone-account-labels.js` (empty label refused, row shape); `test/ui/scenario-standalone-account-groups-flows.js`; `daemon/tests/account_shown.rs::every_account_has_a_label_this_computers_sign_in_too`.
