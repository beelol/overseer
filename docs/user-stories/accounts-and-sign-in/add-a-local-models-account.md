# As the owner, I add an OpenCode account for local models.

**Steps:**
1. Add account → Local models · OpenCode, and type a label.

**Expected:**
- The account is made with nothing to sign in to, and Overseer says where its OpenCode settings folder is. (Undecided: current behaviour)
- New Agent offers it for OpenCode.

**Covered by:** Covered. `test/ui/scenario-standalone-accounts-stories.js` (added from Accounts against a fixture OpenCode, so no installed `opencode` is needed: nothing to sign in to, the settings-folder message, New Agent offering it); `test/ui/scenario-main.js`.
