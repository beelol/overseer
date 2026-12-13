# As the owner, I keep working offline on a local model.

**Steps:**
1. With Continuity and local models on, the network goes off during a turn. Or press "Use a local model now".

**Expected:**
- Overseer continues the same agent on the best local model that fits the Mac's memory, in the same worktree. The chat names the model, its context size and its size. (Undecided: current behaviour)
- The agents list still shows one agent.
- The agent menu lists local models with how they fit, for example "fits at 64k" or "too big".
- With no usable local model, Overseer says why and waits.

**Covered by:** Covered. `test/ui/scenario-continuity.js`; `test/ui/scenario-standalone-continuity-way-back.js`; `daemon/tests/handoff.rs::ac91_transition_to_local_when_offline`, `::ac91_without_a_local_model_it_says_why_and_waits`.
