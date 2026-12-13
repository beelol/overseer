# As the owner, I run `scripts/deploy --rollback` when a build is bad.

**Steps:**
1. Run `scripts/deploy --rollback`, then `scripts/deploy --status`.

**Expected:**
- The previous build is installed and running.
- Agents, accounts and data are unchanged, and logins are untouched.
- `--status` shows what was rolled back.

**Covered by:** Covered. `test/deploy/run.js` ("--rollback brings A back; data and logins intact; --status shows it").
