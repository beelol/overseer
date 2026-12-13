# As the owner, I have Overseer share what one agent did with another, and new agents get briefed on their neighbours.

**Steps:**
1. Ask "Share what Big change did with Reader" and say Yes.
2. Start a second agent in a repository where another is working.

**Expected:**
- A large change is shared as a patch file or a branch. The card shows each agent's delivery state.
- The new agent's chat shows my words, and Overseer's briefing as one folded card.

**Covered by:** Partly — the share is made through the daemon. The briefing is checked fully. `test/ui/scenario-oversight.js`; `test/ui/scenario-quiet-overseer.js`; `daemon/tests/overseer.rs::ac191_context_passed_between_agents`, `::ac190_briefing_and_channel`.
