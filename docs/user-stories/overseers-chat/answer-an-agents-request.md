# As the owner, I answer a waiting agent from a card in Overseer's chat.

**Steps:**
1. An agent Overseer started asks for permission.
2. Click Allow once or Deny on the card in Overseer's chat.

**Expected:**
- The card appears by itself, naming the agent, with Allow once, Deny and Open. (Undecided: current behaviour)
- One answer lets the agent go on. Both copies of the card settle.
- An agent that Overseer started and that runs out of usage shows one card saying no other account can take it.
- Agents I started myself don't show up here.

**Covered by:** Covered. `test/ui/scenario-talk.js`; `test/ui/scenario-standalone-notices.js` (parts 2 and 3); `test/ui/scenario-standalone-owner-slots.js`; `daemon/tests/needs_you_requests.rs::overseer_relays_a_block_of_its_own_task`.
