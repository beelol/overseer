# As the owner, I open New Agent, type a task and press Enter.

**Steps:**
1. Press ⌥⌘N, or run "Overseer: New Agent" from the command palette. (Undecided: current behaviour)
2. Pick the agent, for example Claude Code, with the agent chip.
3. Type "Say hello" and press Enter. Do the same with Codex.

**Expected:**
- The new agent opens in the Agent view in the middle, with its task as the title. Overseer chat stays on the right. (Undecided: current behaviour)
- The command palette offers New Agent as soon as Overseer is ready, also after a reload or restart. (Undecided: current behaviour)
- Next time, New Agent starts on Overseer's own default agent program, model and account, in the last repository I used.

**Covered by:** Covered. `test/ui/scenario-composer.js` (Claude Code and Codex started by keyboard; real ⌥⌘N); `test/ui/scenario-new-agent-palette.js`; `test/ui/scenario-arrangement.js`.
