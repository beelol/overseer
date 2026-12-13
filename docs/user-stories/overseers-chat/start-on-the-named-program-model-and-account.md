# As the owner, I say "on Codex" or "on my work account", and the agent runs exactly there.

**Steps:**
1. Ask Overseer for an agent and name the program, model or account. Click Yes.

**Expected:**
- The proposal says what was picked and why.
- The agent runs on exactly that program, model and account.

**Covered by:** Partly — only the daemon checks the choice. No app test names a program, model or account in the chat or checks what the proposal says. `daemon/tests/overseer_brain.rs::ac237_named_harness_model_and_account_start_there`, `::ac237_an_unnamed_start_follows_the_route_pick`.
