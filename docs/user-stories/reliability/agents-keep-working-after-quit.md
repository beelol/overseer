# As the owner, I quit Overseer.app while agents work, and they carry on.

**Steps:**
1. Start an agent, quit the app, and reopen it.

**Expected:**
- The agent kept running, and its view and history come back.
- On quitting with agents running, Overseer sends one notification naming them and how to stop them.

**Covered by:** Partly — the notification on quitting is checked only in the daemon, with the window connections faked. `test/ui/scenario-restore.js` (the agent still runs after quit and reopen); `daemon/tests/protocol.rs::ac45_last_vscode_window_closing_with_active_runs_posts_a_notice_but_a_reload_does_not`. The LIVE `test/ui/scenario-background.js` still describes VS Code.
