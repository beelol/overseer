# As the owner, I pick up a conversation I started in the Claude Code or Codex terminal app.

**Steps:**
1. Run "Overseer: Open a Claude Code or Codex Session…".
2. Pick a session and choose Local or Worktree. Send a message.

**Expected:**
- The list shows this folder's sessions, newest first, with the first prompt, when, and how many messages.
- The agent opens with the earlier conversation and the line "Opened from Claude Code · 2 earlier turns above".
- The message continues the tool's own session, so the agent remembers.

**Covered by:** Partly — only a Claude Code session is opened and continued in the app. A Codex session is only listed; continuing it is checked in the daemon. `test/ui/scenario-resume-session.js`; `daemon/tests/harness_sessions.rs::g5_opening_a_codex_session_resumes_its_thread_on_the_app_server`.
