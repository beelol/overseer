# As the owner, I pick which account, model and effort Overseer's own chat runs on.

**Steps:**
1. Click the model and account chip at the top of Overseer's chat and pick an account. Pick an effort beside it. (Conflict: owner to decide)
2. Send a message. Later, remove that account.

**Expected:**
- The chip names Overseer's model, then its exact account.
- The next turn runs on the chosen account, model and effort. The choice survives a restart. (Conflict: owner to decide)
- If the account is removed, Overseer picks another allowed account of the same tool, or asks me to choose and sends nothing until I do.

**Covered by:** Partly — no test picks Overseer's model in the app; it is set through the daemon. `test/ui/scenario-overseer-account.js`; `test/ui/scenario-overseer-account-recovery.js`; `test/ui/scenario-standalone-overseer-effort.js`; `test/ui/scenario-agent-models.js`; `daemon/tests/overseer_brain.rs::ac107_talk_to_overseer_starts_on_the_exact_selected_account`.
