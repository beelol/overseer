# Overseer watching over agents, and goals

8 stories: 8 Partly.

In these stories the daemon tests are thorough. The app tests set each case up behind the scenes and only check what the app shows, so no story here is checked from the owner's own request.

### Choose how much Overseer does on its own
**As the owner, I** set Overseer to Ask first, Steer or Auto.
**Steps:**
1. In Overseer's message box, open "…" and switch Auto on or off.
**Expected:**
- At Auto, agents' waiting permissions are answered without me.
- At Steer, what I asked for goes out after a short pause in which I can cancel.
- At Ask first, everything waits for my yes.

**Covered by:** Partly — the switch and Auto answering permissions are checked in the app. Steer's pause and Ask first are checked only in the daemon. `test/ui/scenario-home.js`; `test/ui/scenario-standalone-owner-report.js`; `daemon/tests/overseer.rs::ac186_levels_decide_how_steer_actions_happen`.

### Hold an agent, then release it
**As the owner, I** have Overseer hold an agent so it starts no new turn, and release it later.
**Steps:**
1. Ask Overseer to hold an agent until something happens. Later, release it.
**Expected:**
- While held, the agent starts no turn. Queued messages wait.
- The list, its grid tile and its chat say it is held, and why.
- Released, the waiting message goes out. A restart keeps the hold.

**Covered by:** Partly — the hold is placed through the daemon, not by asking Overseer, and no app test releases it. `test/ui/scenario-oversight.js` (how a hold looks, in three themes); `daemon/tests/overseer.rs::ac187_holds_and_guardrails`.

### One agent watches another
**As the owner, I** ask Overseer to have one agent watch another and report concerns.
**Steps:**
1. Ask Overseer to have Reviewer watch Docs build.
2. Reviewer raises a concern.
**Expected:**
- The list marks "watched" and "watching".
- The concern shows in both agents' chats and as a card in Overseer's chat.

**Covered by:** Partly — the watch and the concern are made through the daemon; only how they look is checked. `test/ui/scenario-oversight.js`; `daemon/tests/overseer.rs::ac183_digest_carries_reports_check_ins_holds_guardrails_and_watches`.

### Overseer shares one agent's work with another
**As the owner, I** have Overseer share what one agent did with another, and new agents get briefed on their neighbours.
**Steps:**
1. Ask "Share what Big change did with Reader" and say Yes.
2. Start a second agent in a repository where another is working.
**Expected:**
- A large change is shared as a patch and a branch. The card shows each agent's delivery state.
- The new agent's chat shows my words, and Overseer's briefing as one folded card.

**Covered by:** Partly — the share is made through the daemon. The briefing is checked fully. `test/ui/scenario-oversight.js`; `test/ui/scenario-quiet-overseer.js`; `daemon/tests/overseer.rs::ac191_context_passed_between_agents`, `::ac190_briefing_and_channel`.

### Overseer answers agents' questions
**As the owner, I** let agents ask Overseer questions and get answers without me passing them on.
**Steps:**
1. An agent working beside others asks Overseer a question.
**Expected:**
- The question shows in Overseer's chat, and Overseer's answer reaches the agent.

**Covered by:** Partly — checked only in the daemon; no app test shows the question or the answer. `daemon/tests/overseer.rs::ac190_briefing_and_channel`, `::ac190_a_question_waits_for_overseers_first_turn_and_survives_start_fresh`.

### Settle a conflict between two agents
**As the owner, I** see when two agents change the same lines and choose what to do.
**Steps:**
1. Two agents edit the same lines of a file.
2. On the conflict card in Overseer's chat, choose Assign, Sequence, Share or Dismiss.
**Expected:**
- The card names both agents and the file and line.
- The choice is carried out. For example, Sequence holds one agent until the other finishes.

**Covered by:** Partly — the app test only opens the Assign menu; no choice is carried out in the app. `test/ui/scenario-oversight.js`; `daemon/tests/overseer.rs::ac192_conflicts_between_agents_in_flight`, `::ac192_area_lines_and_card_actions`.

### Give an agent a goal
**As the owner, I** give an agent a goal so it keeps going until the goal holds.
**Steps:**
1. In the agent's chat menu, choose Set goal…, type the condition, and choose how it is checked.
2. When it waits on me, click Holds or Not yet. Later, Clear it.
**Expected:**
- The agent's row shows "Goal: Waiting on you". The chat shows the condition and its state.
- Holds marks it done. Clear leaves a "Cleared by the owner" record.

**Covered by:** Partly — no test uses Set goal…; the goal is made through the daemon. Holds and Clear are clicked in the app. `test/ui/scenario-goals.js`; `daemon/tests/goals.rs`.

### Give Overseer a goal across agents
**As the owner, I** give Overseer a goal such as "keep going until both agents finish and are reviewed".
**Steps:**
1. Tell Overseer the goal and say Yes to its proposal.
**Expected:**
- Overseer's chat shows "Overseer goal · <condition> · Set by owner".
- Overseer keeps checking until the goal holds, and stops when it holds or can't make progress.

**Covered by:** Partly — in the app the message and the Yes go through the daemon, and only the goal line is checked. `test/ui/scenario-goals.js`; `daemon/tests/overseer_goals.rs`.
