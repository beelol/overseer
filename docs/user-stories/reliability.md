# Reliability

4 stories: 1 Covered, 3 Partly.

### Agents keep working when I quit the app
**As the owner, I** quit Overseer.app while agents work, and they carry on.
**Steps:**
1. Start an agent, quit the app, and reopen it.
**Expected:**
- The agent kept running, and its view and history come back.
- On quitting with agents running, Overseer sends one notification naming them and how to stop them.

**Covered by:** Partly — the notification on quitting is checked only in the daemon, with the window connections faked. `test/ui/scenario-restore.js` (the agent still runs after quit and reopen); `daemon/tests/protocol.rs::ac45_last_vscode_window_closing_with_active_runs_posts_a_notice_but_a_reload_does_not`. The LIVE `test/ui/scenario-background.js` still describes VS Code.

### Stop all agents and the daemon
**As the owner, I** choose Stop Agents and Daemon… to stop everything at once.
**Steps:**
1. Choose Stop Agents and Daemon… from the agents list's menu and confirm.
**Expected:**
- The confirmation says how many agents are running.
- After confirming, every agent stops, the daemon exits, and nothing is left running.

**Covered by:** Partly — no app test confirms the dialog and checks that agents stop; the app test reads the dialog and cancels. `test/ui/scenario-swarm-native-start.js`; `daemon/tests/protocol.rs::ac45_stop_all_interrupts_runs_forces_stragglers_and_exits_the_daemon`.

### After a daemon crash, running agents are picked up again
**As the owner, I** keep my agents if Overseer's background program crashes or restarts.
**Steps:**
1. With agents running, the daemon is killed and starts again.
**Expected:**
- The app briefly shows "disconnected", starts the daemon again and reconnects. Layout and drafts are kept.
- An agent still running is picked up again, never started twice. Output it wrote meanwhile is kept.
- An agent whose process died is shown as lost, and never restarted on its own.

**Covered by:** Partly — no test checks how a picked-up or lost agent looks in the app. `daemon/tests/protocol.rs::ac05_ac07_state_survives_daemon_crash_and_reattaches`, `::ac07_lost_session_is_reported_not_running`; `daemon/tests/shared_launch.rs`; `test/ui/scenario-main.js`; `test/ui/scenario-layout-persist.js`.

### A busy database shows a plain message
**As the owner, I** see a plain sentence when Overseer can't save its data for a moment, never database errors.
**Steps:**
1. While Overseer's database is busy, stop an agent whose chat is on screen and one whose chat is not.
**Expected:**
- The on-screen chat shows "Overseer could not read or save its own data just now. Try again in a moment."
- The other agent is named in the window's status line, with the same words.
- No "database is locked" text anywhere. The agent stops once the database is free.

**Covered by:** Covered. `test/ui/scenario-storage-unavailable.js` (a real lock on the test daemon's database).
