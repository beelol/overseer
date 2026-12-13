# As the owner, I add an OpenCode account for local models.

**Steps:**
1. Add account → Local models · OpenCode, and type a label.

**Expected:**
- The account is made with nothing to sign in to, and Overseer says where its OpenCode settings folder is.
- New Agent offers it for OpenCode.

**Covered by:** Partly — the test adds the account only when an `opencode` program is installed on the Mac; otherwise the step cannot pass. The message about the settings folder is not checked. `test/ui/scenario-main.js`.
