# Working with a running agent

8 stories: 6 Covered, 2 Partly.

### Look at an agent through its tabs
**As the owner, I** open an agent and switch between Chat, Code, Diffs and Audit.
**Steps:**
1. Click an agent in the agents list.
2. Switch between the tabs.
**Expected:**
- Chat opens first.
- Code follows the file the agent is editing, at the changed line.
- Diffs shows only the changed files.
- Audit shows one short row per action, which opens to the full command, output or change.

**Covered by:** Covered. `test/ui/scenario-agent-head.js`; `test/ui/scenario-agent-opens-every-time.js`; `test/ui/scenario-standalone-owner-report.js` (Audit rows).

### Write to an agent while it works
**As the owner, I** write to an agent mid-turn: steer it, queue a message, or stop it and send.
**Steps:**
1. While it works, type and press Enter.
2. Or press Ctrl+Enter.
3. Or press ⌥Enter.
**Expected:**
- Enter sends the message into the running turn where the tool allows it. Otherwise it is queued and the chat says why.
- Ctrl+Enter queues it, shown as Queued, and sends it when the turn ends.
- ⌥Enter stops the turn and sends the message at once.

**Covered by:** Partly — no app test presses Enter while an agent works, though it is the normal way to steer; only the daemon is checked. `test/ui/scenario-parity.js` (queue and ⌥Enter, Claude Code); `daemon/tests/steer.rs` (Claude Code, Codex and OpenCode).

### Stop an agent and keep its queued messages
**As the owner, I** stop an agent and decide what happens to the messages waiting for it.
**Steps:**
1. In the agent's reply box, press Esc while it works.
2. On an agent with two queued messages, press Stop.
3. Use Send queued, Remove on one message, or Clear.
**Expected:**
- Esc stops the agent and keeps what I typed. With nothing running, Esc does nothing.
- After Stop, nothing queued is sent. The chat shows "Queue paused" with both messages in order.
- Send queued sends them in order. Remove takes out one. Clear sends nothing.

**Covered by:** Covered. `test/ui/scenario-standalone-esc-stops.js`; `test/ui/scenario-queue-pause.js`; `daemon/tests/queue_pause.rs`. Checked with Claude Code only.

### Answer a permission request
**As the owner, I** see what an agent wants to do, and allow or decline it.
**Steps:**
1. An agent in Ask first asks to run a command or write a file. Open its chat.
2. Press Allow once, Allow for this session or Decline, or type a reply.
3. Or press Shift+Tab to move the agent to Accept edits, or answer from its tile in the grid.
**Expected:**
- The card names the tool ("Claude Code asks to use Bash") and shows the whole command, or the file path.
- Allow for this session means the same tool is not asked again. An answered card shrinks to one line.
- A typed reply declines with my note as the reason.
- Codex requests are answered the same way.

**Covered by:** Covered. `test/ui/scenario-standalone-request-cards.js`; `test/ui/scenario-answer-waiting.js`; `test/ui/scenario-standalone-reply-box.js`; `test/ui/scenario-conversation.js` (Codex). A plan's "Approve the plan" and "Keep planning" buttons are shown but never pressed.

### Answer an agent's question
**As the owner, I** answer a question an agent asks, in its chat or from Overseer chat.
**Steps:**
1. The agent asks a multiple-choice question. Click an option in its chat.
2. Or click an option on the copy of the question in Overseer chat, or tell Overseer "take the first one".
**Expected:**
- The question shows with one button per option and a free-text answer.
- Overseer chat names the agent that asks.
- Any of the three answers reaches the agent and it goes on.

**Covered by:** Covered. `test/ui/scenario-standalone-agent-question.js`; `daemon/tests/agent_questions.rs`. Checked with Claude Code only.

### Rewind or fork from an earlier message
**As the owner, I** undo an agent's work back to one of my messages, or start a copy from there.
**Steps:**
1. On one of my messages, choose Rewind to here and confirm.
2. Or choose Fork from here.
**Expected:**
- The confirmation lists every file that goes back.
- After Rewind the files are as they were before that message, the message is back in the reply box, and the chat says how many files were put back.
- Fork makes "<title> (fork)" in its own worktree. The original is untouched.

**Covered by:** Covered. `test/ui/scenario-rewind-fork.js`; `daemon/tests/rewind_fork.rs`. Checked with Claude Code only.

### A quiet chat
**As the owner, I** read an agent's chat without error noise.
**Steps:**
1. Stop a turn halfway. Let another turn fail. Let the tool shorten its conversation (compact it).
**Expected:**
- A stopped turn reads "Stopped", with no empty error card.
- A failed turn shows its reason once.
- A compaction shows one "Conversation compacted" card with only what the tool reported.

**Covered by:** Covered. `test/ui/scenario-endings.js`; `test/ui/scenario-standalone-compaction-notice.js` (Claude Code and Codex).

### Use the agent like its own terminal app
**As the owner, I** use "/" commands, models, images and file mentions in an agent's reply box, as I would in Claude Code or Codex.
**Steps:**
1. Type "/", pick a command, and send.
2. Pick a model, an effort or a permission mode for this message.
3. Paste an image, type "@READ" and pick README.md, and send.
4. Press Up in the empty box.
**Expected:**
- "/" lists the tool's commands, and the message reaches the tool exactly as typed.
- The model, effort and mode apply to that message.
- The image and the file reach the agent. Up brings back my last message.
- The chat shows how full the context is.

**Covered by:** Partly — checked for Claude Code only. For Codex, nothing checks that a model, effort, image or file mention reaches it. `test/ui/scenario-slash-menu.js`; `test/ui/scenario-chat-models.js`; `test/ui/scenario-parity.js`; `test/ui/scenario-standalone-reply-box.js`.
