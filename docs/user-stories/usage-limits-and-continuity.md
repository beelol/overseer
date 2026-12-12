# Usage limits and Continuity

7 stories: 5 Covered, 1 Partly, 1 Needs the owner/live.

Continuity is the setting that keeps a task going when an account runs out or the network drops.

### An agent at its usage limit moves to another account
**As the owner, I** keep my agent working when its account runs out of usage.
**Steps:**
1. With Continuity on, an agent on account Work A reaches its usage limit.
**Expected:**
- Overseer sends the next turn to another allowed account of the same tool (Work B), in the same conversation. It never picks an account that is off.
- The chat shows one card: "Switched this agent to Work · B (was Work · A): its account reached its usage limit". The header names the new account.
- After A's limit resets, the agent stays on B.
- If the account is signed out instead, the same move happens.

**Covered by:** Partly — tested for Claude Code and Codex only; Antigravity and OpenCode limits are not tested. The move after a sign-out is checked only in the daemon. `test/ui/scenario-standalone-limit-replies.js` (each tool's exact recorded limit reply); `test/ui/scenario-standalone-account-groups-flows.js` (the card and header); `test/ui/scenario-standalone-continuity-way-back.js` (stays on B); `daemon/tests/limit_replies.rs`; `daemon/tests/handoff.rs::ac295_each_usage_limit_moves_to_whichever_allowed_account_is_available_never_to_one_still_at_its_limit`.

### One clear card when nothing can take over
**As the owner, I** see one clear card when my agent's account is out and no other account can continue it.
**Steps:**
1. An agent reaches its limit with Continuity off, or with every other account off.
2. Use the card: Show the exact error, Retry when it resets, or Continue on another account.
**Expected:**
- One "Usage limit reached" card with the reset time, for example "Resets at … (in 2h 5m)".
- The tool's own words stay folded until asked for. No error codes anywhere.
- Retry when it resets schedules a retry, with Cancel retry.
- Picking another account moves the same agent there, in the same worktree.

**Covered by:** Covered. `test/ui/scenario-rate-limit-card.js`; `test/ui/scenario-standalone-limit-replies.js`; `test/ui/scenario-standalone-account-groups-flows.js` (picking an account from the card); `daemon/tests/limit_replies.rs::codex_none_free_one_card_choices`, `::claude_code_none_free_one_card_choices`.

### The network drops: Overseer waits and retries
**As the owner, I** don't lose work when the connection drops.
**Steps:**
1. The network goes off while an agent works, with no local model to use.
**Expected:**
- The status bar and the agents list say Overseer is offline, with the reason.
- The agent waits instead of failing: one "Waiting for a connection" card says "Your message is kept", with Use a local model now, Retry now and Stop.
- When the connection comes back, the kept message is sent once and the turn finishes.
- After 36 hours it stops and says so.

**Covered by:** Covered. `test/ui/scenario-continuity.js` (offline signs, waiting card, Needs you count, the 36-hour end); `daemon/tests/handoff.rs::ac92_wait_and_retry_never_fail`; `daemon/tests/continuity.rs::ac83_offline_is_told_from_an_outage`.

### Offline, the agent moves to a local model
**As the owner, I** keep working offline on a local model.
**Steps:**
1. With Continuity and local models on, the network goes off during a turn. Or press "Use a local model now".
**Expected:**
- Overseer continues the same agent on the best local model that fits the Mac's memory, in the same worktree. The chat names the model, its context size and its size.
- The agents list still shows one agent.
- The agent menu lists local models with how they fit, for example "fits at 64k" or "too big".
- With no usable local model, Overseer says why and waits.

**Covered by:** Covered. `test/ui/scenario-continuity.js`; `test/ui/scenario-standalone-continuity-way-back.js`; `daemon/tests/handoff.rs::ac91_transition_to_local_when_offline`, `::ac91_without_a_local_model_it_says_why_and_waits`.

### Back online, Overseer leaves the local model
**As the owner, I** get my agent back on its cloud account when the connection or the limits come back.
**Steps:**
1. The connection comes back and stays steady for 20 seconds.
**Expected:**
- Overseer moves the agent back to Claude Code or Codex once, by itself, with the same kind of "Switched this agent to …" card. The files and conversation carry over.
- The offline signs go away.
- A connection that keeps dropping never causes a move.

**Covered by:** Covered. `test/ui/scenario-continuity.js`; `test/ui/scenario-standalone-continuity-way-back.js`; `daemon/tests/handoff.rs::ac93_twenty_seconds_steady_switches_the_agent_back_once_after_its_turn`, `::ac93_flapping_never_switches_and_each_forced_return_doubles_the_wait`.

### Continuity settings are kept and obeyed
**As the owner, I** decide what Continuity may do, and Overseer sticks to it.
**Steps:**
1. Read the first-use notice "Continuity is on" above the composer.
2. Turn Continuity off or on, allow or forbid model downloads and installing Ollama, and untick accounts or local models.
3. Restart, or open a second window.
**Expected:**
- The notice shows once per Mac.
- The choices survive a reload, a second window and a restart.
- They are obeyed even with the window closed: an unticked account or model is never used, and nothing is downloaded or installed unless allowed.

**Covered by:** Covered. `test/ui/scenario-continuity-persist.js`; `test/ui/scenario-continuity.js`; `test/ui/scenario-automatic-accounts.js`; `test/ui/scenario-automatic-policy.js`; `daemon/tests/continuity.rs::ac88_settings_are_kept_and_enforced_by_the_daemon`; `daemon/tests/ollama_install.rs::ac90_nothing_is_installed_or_started_unless_allowed`.

### A real offline session with real agents
**As the owner, I** turn off my real Wi-Fi while a real agent works and keep going on a real local model.
**Steps:**
1. Start a real Codex or Claude Code agent. Turn Wi-Fi off, then on.
**Expected:**
- The same moves as above happen with the real programs, the real network and a real local model.

**Covered by:** Needs the owner/live. `test/ui/scenario-offline-session.js` (LIVE, with the network simulated); the real Wi-Fi switch is the owner's own check.
