# As the owner, I describe work in Overseer's chat, and Overseer starts an agent after my yes.

**Steps:**
1. Type "start an agent to write the API" and press Enter.
2. Click Yes on Overseer's proposal.

**Expected:**
- Nothing starts before Yes.
- After Yes, a new agent appears in the list and starts working. Its chat shows what Overseer added to the task.
- The proposal card shows each stage: thinking, waiting for my yes, starting, working, done.

**Covered by:** Covered. `test/ui/scenario-trouble.js`; `test/ui/scenario-zero-friction.js`; `test/ui/scenario-one-view.js`; `daemon/tests/overseer_brain.rs::ac231_agents_start_with_what_overseer_knows`.
