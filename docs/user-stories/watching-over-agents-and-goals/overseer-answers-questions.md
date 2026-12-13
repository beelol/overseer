# As the owner, I let agents ask Overseer questions and get answers without me passing them on.

**Steps:**
1. An agent working beside others asks Overseer a question.

**Expected:**
- The question shows in Overseer's chat, and Overseer's answer reaches the agent.

**Covered by:** Partly — checked only in the daemon; no app test shows the question or the answer. `daemon/tests/overseer.rs::ac190_briefing_and_channel`, `::ac190_a_question_waits_for_overseers_first_turn_and_survives_start_fresh`.
