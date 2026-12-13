# As the owner, I decide what Continuity may do, and Overseer sticks to it.

**Steps:**
1. Read the first-use notice "Continuity is on" above the composer.
2. Turn Continuity off or on, allow or forbid model downloads and installing Ollama, and untick accounts or local models.
3. Restart, or open a second window.

**Expected:**
- The notice shows once per Mac.
- The choices survive a reload, a second window and a restart.
- They are obeyed even with the window closed: an unticked account or model is never used, and nothing is downloaded or installed unless allowed.

**Covered by:** Covered. `test/ui/scenario-continuity-persist.js`; `test/ui/scenario-continuity.js`; `test/ui/scenario-automatic-accounts.js`; `test/ui/scenario-automatic-policy.js`; `daemon/tests/continuity.rs::ac88_settings_are_kept_and_enforced_by_the_daemon`; `daemon/tests/ollama_install.rs::ac90_nothing_is_installed_or_started_unless_allowed`.
