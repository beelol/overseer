# Starting agents

10 stories: 6 Covered, 4 Partly.

### Start an agent from New Agent
**As the owner, I** open New Agent, type a task and press Enter.
**Steps:**
1. Press ⌥⌘N, or run "Overseer: New Agent" from the command palette.
2. Pick the agent, for example Claude Code, with the agent chip.
3. Type "Say hello" and press Enter. Do the same with Codex.
**Expected:**
- The new agent opens in the Agent view in the middle, with its task as the title. Overseer chat stays on the right.
- The command palette offers New Agent as soon as Overseer is ready, also after a reload or restart.
- Next time, New Agent starts on the last agent program and repository I used.

**Covered by:** Covered. `test/ui/scenario-composer.js` (Claude Code and Codex started by keyboard; real ⌥⌘N); `test/ui/scenario-new-agent-palette.js`; `test/ui/scenario-arrangement.js`.

### Sending clears the task box at once
**As the owner, I** press Enter and see the box empty right away, with a "sent" sign.
**Steps:**
1. In New Agent, type a task and press Enter.
**Expected:**
- The box is empty within one second and stays empty.
- A "sent" sign shows within one second.
- A draft I haven't sent survives an app restart.

**Covered by:** Covered. `test/ui/scenario-composer-friction.js`; `test/ui/scenario-composer-restoration.js`.

### See why an agent can't start, with the fix
**As the owner, I** see in plain words why Start is off and what fixes it.
**Steps:**
1. In New Agent, pick a signed-out account.
2. Open the agent menu and look at a tool that is not installed.
**Expected:**
- A signed-out account shows "not signed in" with a Sign in button, and Start is off.
- A missing tool says "not installed".

**Covered by:** Covered. `test/ui/scenario-composer.js`.

### Choose the account and model
**As the owner, I** pick which account and which of its models a new agent runs on.
**Steps:**
1. Open the agent chip's Claude Code group. Under Accounts pick "Personal"; under Models pick "Opus".
2. Type a task and start it.
**Expected:**
- The menu lists every account and, for the chosen account, its own models, with "Default" first.
- The chip reads "Claude Code · Opus", and the agent runs on that account and model.
- The choice is the default next time and survives a restart.

**Covered by:** Partly — checked end to end for Claude Code and Antigravity only. For Codex the model list is shown, but no test starts a Codex agent on a picked model. `test/ui/scenario-agent-models.js`; `test/ui/scenario-standalone-antigravity.js`; `test/ui/scenario-standalone-codex-efforts.js` (the Codex list only).

### Choose the reasoning effort
**As the owner, I** pick how hard the new agent thinks.
**Steps:**
1. Open the composer's options menu, pick an effort, and start the agent.
**Expected:**
- The menu offers only the efforts that account's model supports.
- The agent runs at the chosen effort.

**Covered by:** Partly — only Antigravity is checked to run at the chosen effort. For Claude Code and Codex only the menu's list is checked. `test/ui/scenario-standalone-codex-efforts.js`; `test/ui/scenario-standalone-antigravity.js`.

### Start an agent in another repository
**As the owner, I** start an agent in a repository that is not open, without a file dialog.
**Steps:**
1. In New Agent, open the repository chip.
2. Type a path (Tab completes it) and press Enter. Type the task and press Enter.
**Expected:**
- The picker lists recent repositories. A folder that isn't a Git repository is refused in the picker.
- The new repository is added and the agent starts there.
- No folder dialog ever opens.

**Covered by:** Covered. `test/ui/scenario-composer-friction.js`.

### Pick the permission mode for new agents
**As the owner, I** choose Auto, Accept edits or Ask first, and every new agent starts in that mode, whatever tool it uses.
**Steps:**
1. Open the permission chip in the composer and choose Accept edits.
2. Start an agent and read its header.
**Expected:**
- The chip starts on Auto and offers Auto, Accept edits and Ask first.
- Every composer, and the phone, shows the same saved mode.
- The new agent's header says its mode. An agent moved from Claude Code to Codex keeps it.

**Covered by:** Partly — the test starts the agent through the daemon, not by pressing Enter in the composer. It checks the mode Overseer recorded, not the mode each tool was started with. `test/ui/scenario-standalone-permission-mode.js`.

### Use "/" commands in the first message
**As the owner, I** type "/" in New Agent's task box to see the agent's own commands.
**Steps:**
1. Pick Claude Code and type "/". Then pick Codex and type "/".
**Expected:**
- Claude Code lists its commands and skills with descriptions.
- Codex lists none and says its "/" commands run only in its own terminal, so the message goes as written.

**Covered by:** Covered. `test/ui/scenario-slash-menu.js` (last section); `test/ui/scenario-standalone-composer-slash-note.js`.

### Overseer installs the agent programs itself
**As the owner, I** never install Claude Code, Codex or OpenCode by hand.
**Steps:**
1. Start Overseer for the first time and look at each tool under Accounts.
2. Start a Claude Code agent before it is installed. If a tool failed, press Try again.
**Expected:**
- Rows say "Installing…", or "Could not be installed" with a plain reason and Try again. Overseer tries once.
- An agent started early waits ("Installing Claude Code…"), then runs.
- The agent menu shows each tool's version.

**Covered by:** Covered. `test/ui/scenario-standalone-pinned-harnesses.js`; `daemon/tests/harness_pins.rs`.

### Continue a session I began in Claude Code or Codex
**As the owner, I** pick up a conversation I started in the Claude Code or Codex terminal app.
**Steps:**
1. Run "Overseer: Open a Claude Code or Codex Session…".
2. Pick a session and choose Local or Worktree. Send a message.
**Expected:**
- The list shows this folder's sessions, newest first, with the first prompt, when, and how many messages.
- The agent opens with the earlier conversation and the line "Opened from Claude Code · 2 earlier turns above".
- The message continues the tool's own session, so the agent remembers.

**Covered by:** Partly — only a Claude Code session is opened and continued in the app. A Codex session is only listed; continuing it is checked in the daemon. `test/ui/scenario-resume-session.js`; `daemon/tests/harness_sessions.rs::g5_opening_a_codex_session_resumes_its_thread_on_the_app_server`.
