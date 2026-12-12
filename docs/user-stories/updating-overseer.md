# Updating Overseer

2 stories: 1 Covered, 1 Partly.

### Install a new build
**As the owner, I** run `scripts/deploy` to install a new build without breaking running agents.
**Steps:**
1. Run `scripts/deploy` while an agent is running.
**Expected:**
- It waits until no agent runs, then installs the new build and restarts the daemon once.
- With `--no-wait` and an agent running, it changes nothing and says why.
- Overseer.app is rebuilt and reopened.

**Covered by:** Partly — no test checks that Overseer.app is rebuilt and reopened. The automatic deploy after a merge (`test/deploy/self-restart.js`, `test/deploy/auto.js`) is not in the run. `test/deploy/run.js`; `daemon/tests/deploy_shutdown.rs`.

### Roll back to the previous build
**As the owner, I** run `scripts/deploy --rollback` when a build is bad.
**Steps:**
1. Run `scripts/deploy --rollback`, then `scripts/deploy --status`.
**Expected:**
- The previous build is installed and running.
- Agents, accounts and data are unchanged, and logins are untouched.
- `--status` shows what was rolled back.

**Covered by:** Covered. `test/deploy/run.js` ("--rollback brings A back; data and logins intact; --status shows it").
