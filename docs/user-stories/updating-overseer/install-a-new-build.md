# As the owner, I run `scripts/deploy` to install a new build without breaking running agents.

**Steps:**
1. Run `scripts/deploy` while an agent is running.

**Expected:**
- It waits until no agent runs, then installs the new build and restarts the daemon once.
- With `--no-wait` and an agent running, it changes nothing and says why.
- Overseer.app is rebuilt and reopened.

**Covered by:** Partly — no test checks that Overseer.app is rebuilt and reopened. The automatic deploy after a merge (`test/deploy/self-restart.js`, `test/deploy/auto.js`) is not in the run. `test/deploy/run.js`; `daemon/tests/deploy_shutdown.rs`.
