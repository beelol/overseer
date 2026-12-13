# As the owner, I turn on "Follow Overseer's agents" so the Agent view shows whichever agent Overseer just started or messaged. (Undecided: current behaviour)

**Steps:**
1. Click the eye in Overseer's message box.
2. Ask Overseer to start an agent, then to message another. Then click an agent myself.

**Expected:**
- Off (the default): nothing moves when Overseer acts. (Conflict: owner to decide)
- On: the Agent view shows the agent Overseer acted on, and the keyboard stays in Overseer's chat. My own click wins until Overseer acts again.
- The setting survives a restart. (Undecided: current behaviour)

**Covered by:** Covered. `test/ui/scenario-follow-overseer-agents.js`; `test/ui/scenario-one-view.js`.
