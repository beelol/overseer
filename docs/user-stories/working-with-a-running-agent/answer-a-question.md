# As the owner, I answer a question an agent asks, in its chat or from Overseer chat.

**Steps:**
1. The agent asks a multiple-choice question. Click an option in its chat.
2. Or, for an agent Overseer started, click an option on the copy of the question in Overseer chat, or tell Overseer "take the first one".

**Expected:**
- The question shows with one button per option and a free-text answer. (Undecided: current behaviour)
- Overseer chat names the agent that asks.
- Any of the three answers reaches the agent and it goes on.

**Covered by:** Covered. `test/ui/scenario-standalone-agent-question.js`; `daemon/tests/agent_questions.rs`. Checked with Claude Code only.
