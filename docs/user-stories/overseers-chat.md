# Overseer's chat

15 stories: 9 Covered, 6 Partly.

Overseer's chat sits on the right (⌥⌘O). Overseer is an agent that starts, watches and answers the other agents for the owner.

### Ask Overseer what everyone is doing
**As the owner, I** ask Overseer what my agents are doing and get one answer that matches reality.
**Steps:**
1. Press ⌥⌘O, type "What is everyone doing?" and press Enter.
**Expected:**
- On a fresh install, the box already talks to Overseer. There is nothing to pick first.
- Overseer answers with each agent and its status, and starts nothing.
- Overseer's own conversation is not listed as an agent.

**Covered by:** Covered. `test/ui/scenario-talk.js` (the answer matches the daemon's list of agents); `test/ui/scenario-home-overseer.js`; `test/ui/scenario-zero-friction.js`; `daemon/tests/overseer.rs::ac183_roster_equals_state_and_digests_stay_bounded_and_clean`.

### Ask Overseer to start an agent
**As the owner, I** describe work in Overseer's chat, and Overseer starts an agent after my yes.
**Steps:**
1. Type "start an agent to write the API" and press Enter.
2. Click Yes on Overseer's proposal.
**Expected:**
- Nothing starts before Yes.
- After Yes, a new agent appears in the list and starts working. Its chat shows what Overseer added to the task.
- The proposal card shows each stage: thinking, waiting for my yes, starting, working, done.

**Covered by:** Covered. `test/ui/scenario-trouble.js`; `test/ui/scenario-zero-friction.js`; `test/ui/scenario-one-view.js`; `daemon/tests/overseer_brain.rs::ac231_agents_start_with_what_overseer_knows`.

### Overseer starts the agent on the program, model and account I name
**As the owner, I** say "on Codex" or "on my work account", and the agent runs exactly there.
**Steps:**
1. Ask Overseer for an agent and name the program, model or account. Click Yes.
**Expected:**
- The proposal says what was picked and why.
- The agent runs on exactly that program, model and account.

**Covered by:** Partly — only the daemon checks the choice. No app test names a program, model or account in the chat or checks what the proposal says. `daemon/tests/overseer_brain.rs::ac237_named_harness_model_and_account_start_there`, `::ac237_an_unnamed_start_follows_the_route_pick`.

### Pass a message to an agent through Overseer
**As the owner, I** ask Overseer to tell an agent something, and decide with Yes or No.
**Steps:**
1. Type "Tell API tests to add tests". Click Yes on "Send API tests: Please add tests." Another time, click No.
**Expected:**
- Yes: the agent gets the message as its next turn, marked "From Overseer".
- No: the card says Declined, and the agent gets nothing.

**Covered by:** Covered. `test/ui/scenario-talk.js`; `daemon/tests/overseer.rs::ac188_redirect_and_the_queue`.

### Stop Overseer mid-answer, and retry
**As the owner, I** stop Overseer while it answers, and retry a message it couldn't answer.
**Steps:**
1. While Overseer answers, click Stop, which takes Send's place.
2. Under a message Overseer couldn't answer, click Retry.
**Expected:**
- Stop ends Overseer's turn and Send comes back.
- Retry sends the same words once.

**Covered by:** Covered. `test/ui/scenario-owner-chat-controls.js`.

### Overseer's message box stays on screen
**As the owner, I** always see Overseer's message box, however long the conversation is.
**Steps:**
1. Have a conversation of 20 or more messages. Look at the chat at 1280×800 and 1440×900.
**Expected:**
- The message box is fully on screen at both sizes.

**Covered by:** Covered. `test/ui/scenario-home-input.js` (most of the 20 messages are written straight into storage, then the real app is measured).

### Overseer's conversation survives pop-out and restart
**As the owner, I** pop Overseer's chat out, send it back, or restart, and the conversation is still there.
**Steps:**
1. Talk to Overseer, click Pop out, then Send back.
2. Quit and reopen the app.
**Expected:**
- The popped-out window shows the same messages, scrolled to the latest.
- After a restart, the whole conversation is on screen.

**Covered by:** Partly — after quitting and reopening the app, the test checks that the window comes back but not that the messages do. A daemon restart is checked. `test/ui/scenario-standalone-popout-history.js`; `test/ui/scenario-owner-chat-controls.js` (daemon restart); `test/ui/scenario-standalone-popout-restart.js`; `daemon/tests/overseer.rs::ac181_restart_keeps_the_conversation_and_never_repeats_an_action`.

### Follow Overseer's agents
**As the owner, I** turn on "Follow Overseer's agents" so the Agent view shows whichever agent Overseer just started or messaged.
**Steps:**
1. Click the eye in Overseer's message box.
2. Ask Overseer to start an agent, then to message another. Then click an agent myself.
**Expected:**
- Off (the default): nothing moves when Overseer acts.
- On: the Agent view shows the agent Overseer acted on, and the keyboard stays in Overseer's chat. My own click wins until Overseer acts again.
- The setting survives a restart.

**Covered by:** Covered. `test/ui/scenario-follow-overseer-agents.js`; `test/ui/scenario-one-view.js`.

### Choose Overseer's account, model and effort
**As the owner, I** pick which account, model and effort Overseer's own chat runs on.
**Steps:**
1. Click the model and account chip at the top of Overseer's chat and pick an account. Pick an effort beside it.
2. Send a message. Later, remove that account.
**Expected:**
- The chip names Overseer's model, then its exact account.
- The next turn runs on the chosen account, model and effort. The choice survives a restart.
- If the account is removed, Overseer picks another allowed account of the same tool, or asks me to choose and sends nothing until I do.

**Covered by:** Partly — no test picks Overseer's model in the app; it is set through the daemon. `test/ui/scenario-overseer-account.js`; `test/ui/scenario-overseer-account-recovery.js`; `test/ui/scenario-standalone-overseer-effort.js`; `test/ui/scenario-agent-models.js`; `daemon/tests/overseer_brain.rs::ac107_talk_to_overseer_starts_on_the_exact_selected_account`.

### Overseer tells me when agents finish
**As the owner, I** see in Overseer's chat when an agent finishes or is stopped, without asking.
**Steps:**
1. Let agents finish, and stop one.
**Expected:**
- Each one is reported once, as Overseer's own message, even before I've said anything to Overseer.
- Two agents that finish together are one message naming both.
- Nothing is reported twice, even across a restart.

**Covered by:** Covered. `test/ui/scenario-standalone-finish-reports.js`; `daemon/tests/finish_reports.rs`.

### Overseer tells me what happened while I was away
**As the owner, I** come back and first see one line about what happened.
**Steps:**
1. Leave Overseer closed while agents finish in two repositories, and one fails.
2. Open Overseer. Ask "What happened while I was away?".
**Expected:**
- The newest message is one line, for example "While you were away: 4 finished and 1 failed in shop-api; 3 finished in docs."
- Asking gives the same line, with no model turn.
- Coming back again updates that line instead of adding another.

**Covered by:** Covered. `test/ui/scenario-away.js` (a window reload stands in for being away); `test/ui/scenario-standalone-owner-slots.js`; `daemon/tests/overseer_brain.rs::ac253_overseer_leads_with_what_happened_while_you_were_away`.

### Overseer checks finished work and offers the next step
**As the owner, I** get Overseer's verdict on finished work and a proposed next step.
**Steps:**
1. Let an agent finish. Read Overseer's card and click Yes on its proposal.
**Expected:**
- Passing work: "… did it", citing the test output, with a merge proposed.
- Failing work: "… is not done yet", citing the failure, with a fix message proposed.
- Nothing is merged or sent without my Yes. If I merge it myself, the proposal closes as "Done already".

**Covered by:** Partly — the verdicts and the Yes are checked only in the daemon. The app test only shows a merge proposal (made through the daemon) closing as "Done already". `daemon/tests/overseer_brain.rs::ac238_overseer_checks_finished_work_and_offers_the_next_step`; `test/ui/scenario-quiet-overseer.js`.

### A stuck, failed or limited agent comes back to Overseer
**As the owner, I** am told plainly when an agent is in trouble, and fix it with one Yes.
**Steps:**
1. An agent hits its usage limit, fails, or stops making progress.
2. Read Overseer's card and click Yes on "Continue … on Work".
**Expected:**
- One card with a plain reason and no error codes anywhere.
- Yes moves the same agent to another account, in the same worktree, and it finishes.
- Overseer offers only accounts that can take the work now.

**Covered by:** Partly — only the usage-limit case is checked in the app. Failed and stuck agents are checked only in the daemon. `test/ui/scenario-trouble.js`; `daemon/tests/overseer_brain.rs::ac239_stuck_failed_and_limited_agents_come_back_to_overseer`; `daemon/tests/overseer_chat_starts.rs::a_trouble_card_offers_only_accounts_usable_now_and_follows_a_group_turned_on`.

### Answer an agent's request from Overseer's chat
**As the owner, I** answer a waiting agent from a card in Overseer's chat.
**Steps:**
1. An agent Overseer started asks for permission.
2. Click Allow once or Deny on the card in Overseer's chat.
**Expected:**
- The card appears by itself, naming the agent, with Allow once, Deny and Open.
- One answer lets the agent go on. Both copies of the card settle.
- An agent that Overseer started and that runs out of usage shows one card saying no other account can take it.
- Agents I started myself don't show up here.

**Covered by:** Covered. `test/ui/scenario-talk.js`; `test/ui/scenario-standalone-notices.js` (parts 2 and 3); `test/ui/scenario-standalone-owner-slots.js`; `daemon/tests/needs_you_requests.rs::overseer_relays_a_block_of_its_own_task`.

### Overseer's chat when its account can't answer
**As the owner, I** am told plainly when Overseer's account can't answer, and Overseer moves to another account when allowed.
**Steps:**
1. Overseer's account is signed out, or out of usage. Send Overseer a message.
**Expected:**
- With Continuity off: "Overseer couldn't answer: your Claude account … is signed out." with Sign in, and Retry on my message.
- With no account available: "Overseer can't answer: no account is available.", with the reason for each account.
- With another allowed account: Overseer moves its chat there, says so, and answers with the conversation so far.

**Covered by:** Partly — the app test uses a signed-out account only. Running out of usage is checked only in the daemon. `test/ui/scenario-standalone-overseer-chat-notices.js`; `test/ui/scenario-owner-chat-controls.js`; `daemon/tests/overseer_chat_continuity.rs::out_of_usage_moves_the_chat_like_a_sign_out`.
