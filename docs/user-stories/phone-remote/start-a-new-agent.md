# As the owner, I start a new agent from my phone in one of my repositories.

**Steps:**
1. Agents → New agent. Pick the repository, the tool, the account and model, type the task and tap Start.

**Expected:**
- Only repositories Overseer knows are offered, with the account's own models.
- Start sends one request and opens the new agent. An account in a group that is off is refused with a reason. (Undecided: current behaviour)

**Covered by:** Partly — the daemon starts agents for a phone and refuses what it should. The form is checked only against a fake Mac. `daemon/tests/gateway.rs`; `daemon/tests/account_groups.rs::ac320_the_phone_switches_groups_through_the_daemon_and_sees_the_macs_switches`; `phone/src/screens/__tests__/NewAgentScreen.test.tsx`.
