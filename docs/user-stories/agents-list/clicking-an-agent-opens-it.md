# As the owner, I click an agent and it shows in the middle, without the layout changing.

**Steps:**
1. Click an agent. Close its Agent view. Click it again.
2. Click two agents quickly.
3. While Overseer starts an agent on its own, keep typing in Overseer's chat.

**Expected:**
- The agent opens in the middle every time. The widths don't change.
- Two quick clicks end on the second agent.
- An agent whose files can't be read shows its title and one plain sentence. (Undecided: current behaviour)
- An agent Overseer starts doesn't take over the view or the keyboard.

**Covered by:** Covered. `test/ui/scenario-agent-opens-every-time.js`; `test/ui/scenario-own-layout.js`.
