# Overseer user stories

This is the list of what the owner does with Overseer every day. Each story lists the steps the owner takes in the app and what they should see. Under each story, a line says which tests check it.

The standalone Mac app is the only Mac surface. The phone app is included. The terminal app and VS Code are left out.

## How to read the "Covered by" line

- **Covered**: a test in `scripts/test-all` does the owner's steps and checks the results. It runs in the real app or against a real daemon (Overseer's background program).
- **Partly**: some steps or results are checked and others are not. The line says what is missing.
- **Not covered**: no test does it.
- **Needs the owner/live**: it can only be checked with paid turns, real accounts, a real device or the owner's own eyes or ears.

Some words used in the test notes:

- **Fixture programs.** The app tests run a hidden copy of the app with its own daemon. Scripted stand-ins replace Claude Code, Codex and the other agent programs, so no paid turns are spent. A story about the app's own behaviour counts as Covered with these stand-ins.
- **LIVE tests** spend paid turns on real accounts. `scripts/test-all` runs them only with `--live`.
- **ON SCREEN tests** open menus on the Mac's real screen. They run only when named with `--only=`.
- **Daemon tests** (`daemon/tests/*.rs`) start a real daemon and talk to it the way the app does. They cover what the daemon does, not what the app shows.
- **Helper tests** (`test/unit/*.js`) check small pieces of code. They never count as covering a story.

## Summary

| Area | Stories | Covered | Partly | Not covered | Needs the owner/live |
| --- | --- | --- | --- | --- | --- |
| First run and the main window | 10 | 8 | 2 | 0 | 0 |
| Accounts and sign-in | 9 | 7 | 2 | 0 | 0 |
| Account groups | 6 | 4 | 2 | 0 | 0 |
| Usage limits and Continuity | 7 | 5 | 1 | 0 | 1 |
| Starting agents | 10 | 6 | 4 | 0 | 0 |
| Working with a running agent | 8 | 6 | 2 | 0 | 0 |
| Real agent programs | 4 | 0 | 1 | 0 | 3 |
| Overseer's chat | 15 | 9 | 6 | 0 | 0 |
| Overseer watching over agents, and goals | 8 | 0 | 8 | 0 | 0 |
| The agents list | 11 | 9 | 2 | 0 | 0 |
| The Agent grid | 6 | 5 | 1 | 0 | 0 |
| Reviewing and landing changes | 11 | 9 | 2 | 0 | 0 |
| Projects, worktrees and files | 8 | 5 | 3 | 0 | 0 |
| Mods and skills | 10 | 3 | 7 | 0 | 0 |
| Notifications and the menu bar | 4 | 1 | 3 | 0 | 0 |
| Voice and audio | 6 | 5 | 0 | 0 | 1 |
| Swarm | 4 | 4 | 0 | 0 | 0 |
| Phone remote | 13 | 0 | 12 | 0 | 1 |
| Settings and themes | 3 | 1 | 2 | 0 | 0 |
| Reliability | 4 | 1 | 3 | 0 | 0 |
| Updating Overseer | 2 | 1 | 1 | 0 | 0 |
| **Total** | **159** | **89** | **64** | **0** | **6** |

No story has nothing at all behind it. The gaps are stories that are checked only halfway: often the daemon does the work but nothing checks what the app shows, or the reverse.

## The five biggest gaps

Ranked by how much the owner would feel them in daily use.

1. **Real Claude Code, Codex and Antigravity runs are not in the test run.** The normal test run uses scripted stand-ins. Real agents are tested only by LIVE tests, and several of those still describe the retired VS Code window (`scenario-claude-live.js`, `scenario-codex-live.js`). A change in a real program's output can break daily use with every test still passing.
2. **Writing to a working agent is half-checked.** Pressing Enter while an agent works is the normal way to steer it, and no app test presses it; only the daemon is tested. For Codex agents, no test checks that a picked model, effort, pasted image or @-mentioned file reaches Codex. Starting a Codex agent on a picked model or effort, and resuming a Codex session in the app, are not checked either.
3. **What the owner asks Overseer to do is not tested from the chat.** Holds, watches, shared context, conflicts and goals all have thorough daemon tests. The app tests create them behind the scenes and only check how they look. No test asks Overseer in its chat to start an agent on a named program, model or account, and checks the result.
4. **The phone app never talks to a real Mac in the test run.** Each phone screen is tested against a fake Mac, and the Mac side is tested with a stand-in phone. The tests that join the two (`phone/integration`, `phone/e2e`) are run by nothing. The test run also turns phone access on for the local network, while the owner's app uses Tailscale by default.
5. **Notifications and the menu bar are not checked as the owner sees them.** No test shows a real macOS notification or clicks one; a log stands in for the banner. The menu-bar item's real menu is checked only by ON SCREEN tests that the normal run skips.

---

## First run and the main window

### First launch opens as Overseer
**As the owner, I** open Overseer for the first time and see Overseer's own window, not an editor.
**Steps:**
1. Open Overseer.app with a brand-new profile.
**Expected:**
- The theme is Overseer Dark. There is no activity bar, tab strip, breadcrumbs, bottom panel or editor chat.
- The left side shows only the agents list (Hierarchy) and Accounts.
- With no agent yet, Overseer chat fills the window.
- At 1440×900, an agent waiting for permission still shows whole labels and is listed under Needs you as "Approve".

**Covered by:** Covered. `test/ui/scenario-standalone-identity.js` (empty profile: theme, no editor parts, only Hierarchy and Accounts, Overseer chat at full width); `test/ui/scenario-first-launch-width.js` (shipped profile at 1440×900 and narrower).

### The window keeps its three pieces, and Reset puts them back
**As the owner, I** always find the agents list on the left, the Agent view in the middle and Overseer chat on the right.
**Steps:**
1. Open an agent and the Agent grid, drag a divider, and try the editor's split, move, join and close commands.
2. Run Reset Overseer Layout.
**Expected:**
- Split, move, join and close change nothing. No piece has a tab you can drag.
- Reset brings back Agent view, Agent grid and Overseer chat at their default widths, and closes any stray editor.
- Closing the grid gives its space back to the other pieces.
- Reset also brings popped-out windows back.

**Covered by:** Partly — no test in the run checks that Reset brings popped-out windows back. `test/standalone/scenario-reset-popouts-visible.js` does, but `scripts/test-all` does not run it. Checked: `test/ui/scenario-overseer-window.js` (startup layout, Reset, closing the grid); `test/ui/scenario-standalone-popout.js` and `test/ui/scenario-standalone-resize-slots.js` (editor commands change nothing); `test/ui/scenario-standalone-owner-identity.js` (the grid closes, reopens at its width, stays closed after a restart).

### Files open in the File window, never in the main window
**As the owner, I** open a file and it goes to one separate File window, while my main window stays as it was.
**Steps:**
1. In an agent's Code tab, click a file, then ⌘-click a file.
2. Use Open beside, press ⌘N, open Settings and Show Daemon Log.
3. Close File window tabs, then restart the app.
**Expected:**
- A plain click shows the file inside the Agent view.
- Everything else opens as a tab in the File window, named after its agent, for example "main.ts · Fix sign-in".
- In the File window, TypeScript errors are underlined and hover and go-to-definition work.
- Tabs close with × or a middle-click. After a restart the File window's files are still open, and nothing lands in the main window.

**Covered by:** Covered. `test/ui/scenario-standalone-file-window.js` (every route, with a watcher for stray editors; TypeScript checks; tabs; restart); `test/ui/scenario-capabilities-window.js` (a read-only page opens and closes there).

### Nothing the editor opens gets stuck
**As the owner, I** can hit any editor shortcut by accident and never end up with a page stuck over my agents.
**Steps:**
1. Open each of the editor's own pages, previews, diffs, the terminal, side views and new windows, by menu and by shortcut.
**Expected:**
- Each one opens as a File window tab that closes, does nothing, or asks a question that Escape closes.
- Nothing stays in the main window, no extra window opens, and the pieces keep their order and widths.
- ⇧⌘E never replaces the agents list.

**Covered by:** Covered. `test/ui/scenario-standalone-nothing-stuck.js` (every route); `test/ui/scenario-standalone-popout.js` (side bar stays Overseer's, terminal as a File window tab).

### Pop a piece out into its own window, and send it back
**As the owner, I** pop the Agent view, the Agent grid, Overseer chat or an agent's chat into its own window, and send it back later.
**Steps:**
1. Click Pop out on each piece.
2. Pick another agent in the list, and click a grid tile.
3. Click Send back in each window.
**Expected:**
- Each piece gets its own window, titled with the agent's name.
- The popped-out Agent view and agent chat follow the agent I pick. The popped-out grid keeps updating.
- The popped-out Overseer chat shows the same history, scrolled to the latest message.
- Send back puts the piece back at its width. Popping out again reuses the remembered size and place.

**Covered by:** Covered. `test/ui/scenario-standalone-popout.js` (all four pieces, following, Send back, remembered size); `test/ui/scenario-standalone-popout-history.js` (Overseer chat history).

### A restart brings back my windows, layout and place
**As the owner, I** quit and reopen Overseer and find everything where I left it.
**Steps:**
1. Pop out a piece, drag a divider, open an agent's Diffs with a file and a scroll position, pause Follow, and leave a draft in its chat. Leave an agent running.
2. Quit and reopen the app. Also kill the app and reopen it.
**Expected:**
- Each popped-out piece comes back in its own window, on the same display and at the same size, with no extra window.
- If its agent was archived or its display is gone, the piece returns to the main window with no error.
- The divider widths, the selected agent, its tab, file, scroll position, paused Follow, drafts and folded folders all come back.
- The running agent is still running.

**Covered by:** Covered. `test/ui/scenario-standalone-popout-restart.js` (three relaunches, an archived agent, a missing display, after a kill); `test/ui/scenario-restore.js` (view, file, scroll, drafts, running agent); `test/ui/scenario-place.js` (Diffs, Follow and draft); `test/ui/scenario-standalone-resize-slots.js` (widths).

### Drag the dividers between the pieces
**As the owner, I** drag the dividers to give the Agent view or Overseer chat more room.
**Steps:**
1. Drag the divider between the Agent view and Overseer chat, and the one between the grid and the chat.
2. Resize the window, pop a piece out and back, and relaunch.
3. Run Reset Overseer Layout.
**Expected:**
- The widths follow the drag and keep their proportions through a resize, a pop-out and a relaunch.
- Overseer chat never gets narrower than 280 px and the Agent view never narrower than 360 px.
- Reset brings back the default widths.

**Covered by:** Covered. `test/ui/scenario-standalone-resize-slots.js` (real mouse drags); `test/ui/scenario-layout-persist.js` (widths survive a resize, a daemon reconnect and a theme change).

### Jump to a piece (⌥⌘M)
**As the owner, I** press ⌥⌘M, or use Overseer › Jump To, to go straight to a piece.
**Steps:**
1. Press ⌥⌘M and pick Agent Grid, Agent View or Overseer Chat.
2. Do the same while a piece is in its own window.
**Expected:**
- The list shows Hierarchy, Overseer Chat, Agent View, Agent Chat and Agent Grid, once each.
- Picking one puts the keyboard there. Drafts are kept.
- A piece in its own window comes to the front.

**Covered by:** Partly — no test checks that a popped-out window comes to the front (hidden test windows must never take focus), or jumps to Hierarchy or Agent Chat. Checked: `test/ui/scenario-windows.js` (real ⌥⌘M, the app menu, no duplicates, drafts kept); `test/ui/scenario-standalone-design-review.js` (the menu lists every piece).

### Tool windows open on their own and close back to the agents
**As the owner, I** open a tool like Mods or New Agent in its own window and close it to get back.
**Steps:**
1. Click the Mods button beside the Agent grid button. Open New Agent and Extension compatibility.
2. Open Connection and Continuity, Local Models and Audio Mode.
3. Close each one. Quit and reopen the app with a tool window open.
**Expected:**
- Mods, New Agent and Extension compatibility open in normal Mac windows. Opening Mods again reuses its window, at its remembered size.
- Connection and Continuity, Local Models and Audio Mode are short lists that Escape closes.
- The main window never changes. Closing a tool returns to the Agent view.
- After a restart, a tool window comes back showing its page, or not at all. No blank window appears.

**Covered by:** Covered. `test/ui/scenario-standalone-tool-windows.js`; `test/ui/scenario-standalone-tool-restart.js` (two relaunches).

### Clicks and keys act on what I see
**As the owner, I** expect my first click to work wherever the keyboard was, and shortcuts to act only on the agent on screen.
**Steps:**
1. With the keyboard somewhere else, click once on the composer's agent chip, the chat's More button, the Follow/Diffs switch, a tile's pin, or the list's search.
2. With agent A on screen and agents A and B both waiting, press ⌥⌘Y.
3. With no agent on screen, press ⌥⌘Y or run Stop from the command palette.
**Expected:**
- One click does the job.
- ⌥⌘Y answers only agent A.
- With no agent on screen, Overseer asks which agent first and does nothing until one is picked.

**Covered by:** Covered. `test/ui/scenario-first-click.js` (real clicks after moving the keyboard away); `test/ui/scenario-keys-on-screen.js` (real ⌥⌘Y and ⌥⌘J).

---

## Accounts and sign-in

### Add a Claude Code or Codex account and sign in
**As the owner, I** add another Claude Code or Codex account and sign in without leaving Overseer.
**Steps:**
1. In Accounts, choose Add account and pick Anthropic or OpenAI.
2. Type a label, for example "Work ChatGPT".
3. Press Sign In and finish in the browser (for Codex, by browser or by device code).
**Expected:**
- Add account lists four tools, one line each. A tool that is not installed says "not installed".
- One small window opens, "Sign in to Work ChatGPT · Codex". The main window does not change, and a second sign-in opens no second window.
- The row says "Signing in…", then shows the plan and the shortened email. The window closes by itself.
- Closing the window by hand leaves "Not signed in". A failed sign-in says so plainly, with Try again.

**Covered by:** Covered. `test/ui/scenario-accounts.js` (adds and signs in a Codex and a Claude account); `test/ui/scenario-standalone-sign-in-window.js` (the window, closing by hand, failure, device code).

### Add an Antigravity account with Google's code
**As the owner, I** add another Antigravity account by signing in with Google.
**Steps:**
1. Open the agent menu and choose Add account… under Antigravity. Type a label and press Sign In.
2. Paste the code from Google's page into the sign-in window.
**Expected:**
- Google's page opens in the browser, and "Open the page again" reopens it.
- The sign-in window asks for "Code from Google" in one field.
- After the code, the window closes, and both Antigravity accounts show as signed in and are offered in the agent menu.

**Covered by:** Covered. `test/ui/scenario-standalone-antigravity.js`; `test/ui/scenario-standalone-sign-in-window.js` (the Antigravity step). A real Google sign-in is only in the LIVE `test/ui/scenario-standalone-antigravity-live.js`.

### Add a local-models account (OpenCode)
**As the owner, I** add an OpenCode account for local models.
**Steps:**
1. Add account → Local models · OpenCode, and type a label.
**Expected:**
- The account is made with nothing to sign in to, and Overseer says where its OpenCode settings folder is.
- New Agent offers it for OpenCode.

**Covered by:** Partly — the test adds the account only when an `opencode` program is installed on the Mac; otherwise the step cannot pass. The message about the settings folder is not checked. `test/ui/scenario-main.js`.

### This computer's own sign-in is named by its account
**As the owner, I** see the Claude Code and Codex sign-ins already on this Mac, named by their own account.
**Steps:**
1. Open Overseer on a Mac where Claude Code is signed in and Codex is not.
2. Start an agent on that sign-in and look at its chat header, account switcher and usage-limit card.
**Expected:**
- The Claude row is named by its shortened email. The Codex row reads "ChatGPT" and "Not signed in". Both tooltips say "This computer's sign-in".
- The agent's header, switcher and limit card use the same name.
- Nothing says "Mac's default login".

**Covered by:** Covered. `test/ui/scenario-standalone-sign-in-names.js` (Dark and Light); `test/ui/scenario-accounts.js` (only this sign-in follows the desktop app's account); `daemon/tests/account_shown.rs::ac235_the_default_login_and_a_named_account_show_provider_plan_and_shortened_email`.

### Every account has a label and the same row shape
**As the owner, I** give each account a short label and see every account drawn the same way.
**Steps:**
1. Add an account and leave the label empty.
2. Rename an account from its row menu.
3. Look at Accounts.
**Expected:**
- An empty label is refused with "A label is required".
- A new label stays, even after Overseer reads the account again.
- Each row shows the label, an outlined plan chip and the email in gray, with usage on the line below.

**Covered by:** Partly — no test uses the row's Rename Account… menu item; renaming is done only through the daemon. `test/ui/scenario-standalone-account-labels.js` (empty label refused, row shape); `test/ui/scenario-standalone-account-groups-flows.js`; `daemon/tests/account_shown.rs::every_account_has_a_label_this_computers_sign_in_too`.

### See a signed-out account and sign it back in
**As the owner, I** can tell at a glance which accounts are signed out, and sign one back in.
**Steps:**
1. Choose Sign Out on an account, or let its sign-in expire.
2. Send an agent on it a message.
3. Press "Sign in again" in its chat.
**Expected:**
- The row reads "Not signed in" with no leftover email. Its menu offers Sign In.
- New Agent shows the account as unavailable with "Sign in first".
- The turn fails with a plain "sign-in expired" message and a "Sign in again" button. After signing in, the next message works.
- Only that account changes.

**Covered by:** Covered. `test/ui/scenario-standalone-signed-out-label.js`; `test/ui/scenario-signin.js`; `test/ui/scenario-accounts.js` (Sign Out from the menu); `daemon/tests/account_shown.rs::an_expired_claude_sign_in_reads_not_signed_in_and_is_not_picked`.

### Remove an account
**As the owner, I** remove an account I no longer use, including this computer's own sign-in.
**Steps:**
1. Open the account's row menu → Remove Account…, and confirm.
2. Later, add this computer's sign-in back from Add account.
**Expected:**
- Overseer asks first. For this computer's sign-in it says the tool's own login stays.
- The account leaves Accounts and New Agent. Overseer keeps nothing about it. Other accounts are untouched.
- Add account offers "This computer's sign-in", which brings it back under its own name.

**Covered by:** Covered. `test/ui/scenario-accounts.js`; `test/ui/scenario-remove-computer-sign-in.js`; `daemon/tests/account_remove.rs::a_removed_account_leaves_nothing_about_it_in_overseers_data`.

### See each account's usage
**As the owner, I** see how much of each account's usage limits is used.
**Steps:**
1. Run agents on a few accounts and look at Accounts.
2. Start a new agent on an account that is close to its limit.
**Expected:**
- Under each account, small chips such as "5 hours 2%" and "week 6%", exactly as the tool reported. "Usage not reported" when nothing came yet.
- A chip near its limit is in the waiting colour.
- Starting on an account near its limit warns, with the reset time, and offers another account.
- Each turn shows its tokens and cost.

**Covered by:** Covered. `test/ui/scenario-standalone-account-usage.js` (chips match recorded Claude Code and Codex reports); `test/ui/scenario-usage.js` (the warning, turn tokens and cost).

### See which account each agent uses
**As the owner, I** always see which account an agent runs on.
**Steps:**
1. Start agents on different accounts. Look at the agents list, the Agent view, the Agent grid and the composer.
**Expected:**
- Each shows the tool, plan and shortened email, for example "Claude Max · dev…@work.example".
- The account line stays in the same place on every tab.
- The full email is never shown.

**Covered by:** Covered. `test/ui/scenario-account-shown.js`; `daemon/tests/account_shown.rs`.

---

## Account groups

### Sort accounts into groups such as Personal and Work
**As the owner, I** put my accounts into groups such as Personal and Work.
**Steps:**
1. Add a group "Work". Add an account from Work's "Add account" row.
2. Move an account with Move to Group… or by dragging it onto a group. Rename and delete an empty group.
**Expected:**
- With only Personal, no group row and no "Use" chip show.
- Groups are listed with Personal first and "Add group" last. Under each group are its tools, then "Add account".
- An account lands in the group it was added from. A group with accounts cannot be deleted.
- Agent labels carry their group, for example "Work · …".

**Covered by:** Covered. `test/ui/scenario-standalone-account-groups.js`; `test/ui/scenario-account-groups-layout.js`; `test/ui/scenario-standalone-account-groups-flows.js`; `daemon/tests/account_groups.rs`.

### Turn a group or one account off and on
**As the owner, I** turn a whole group, or one account, off and on with one click.
**Steps:**
1. Click "Work" in the group switch, or untick an account in Accounts.
2. Restart Overseer.
3. Turn it back on.
**Expected:**
- The switch reads "Personal · Work off". Work's accounts dim with "Work is off".
- Nothing starts on an account that is off, and Overseer reads nothing from it in the background.
- It stays off after a restart. A switch made on the phone shows on the Mac at once.
- Turned back on, its accounts are usable at once.

**Covered by:** Partly — no app test turns a group back on; every test does that through the daemon. `test/ui/scenario-standalone-account-groups.js` (off by click, restart); `test/ui/scenario-standalone-account-groups-use.js`; `test/ui/scenario-standalone-account-groups-flows.js` (the phone's switch); `daemon/tests/account_groups.rs::ac312_ac324_a_group_or_an_account_that_is_off_refuses_a_new_task_and_starts_nothing`, `::ac324_no_background_read_runs_on_an_account_that_is_off`.

### Pickers say why an account can't be used
**As the owner, I** see in every account picker why an account can't be chosen.
**Steps:**
1. Turn Work off and sign one account out.
2. Open New Agent's account picker, an agent's account picker and the "Use" menu.
**Expected:**
- Work's accounts are dimmed with "Work is off", and choosing one does nothing.
- The agent's picker lists every account; the ones it can't use are disabled with "Turned off", "Not signed in" or "This agent's account".
- An open picker redraws when something changes elsewhere.

**Covered by:** Covered. `test/ui/scenario-standalone-account-groups-flows.js`; `test/ui/scenario-standalone-account-groups-use.js`; `test/ui/scenario-account-groups-layout.js`.

### No usable account is explained before I start
**As the owner, I** am told before I start an agent that no account can run it, and how to fix it.
**Steps:**
1. Put every Codex account in Work and turn Work off.
2. Pick Codex in New Agent.
**Expected:**
- New Agent says "Every Codex account is in a group that is off (Work). Turn one on to start." with a link that opens Accounts.
- With no account at all for that tool, it says "Add an account for this agent." with Add account.

**Covered by:** Partly — the "no account at all" message is not checked. `test/ui/scenario-standalone-account-groups-flows.js` (Codex, group off); `test/ui/scenario-standalone-account-groups-use.js` (Claude Code, group off).

### Choose which groups Overseer may use
**As the owner, I** choose with the "Use" chip which groups Overseer may start new agents in.
**Steps:**
1. With two or more groups, open the "Use" chip under Overseer's chat and tick or untick groups.
2. Ask Overseer to start an agent.
**Expected:**
- The chip appears only once there is more than one group. It reads "Any account" when every group is ticked. A group that is off can't be ticked.
- Overseer starts new agents only in ticked groups. Agents already running stay where they are.
- The choice survives a restart.

**Covered by:** Covered. `test/ui/scenario-account-groups-layout.js` and `test/ui/scenario-standalone-account-groups-use.js` (the chip and its saved choice); `daemon/tests/account_groups.rs::ac321_the_use_chip_chooses_where_a_task_starts_and_nothing_more` (where Overseer starts agents).

### Move an agent to another account myself
**As the owner, I** move an agent to another account from its account picker.
**Steps:**
1. Open the agent's account line and untick its account, or tick an account in another group.
**Expected:**
- It says the agent moves at its next turn.
- The next turn runs on the chosen account in the same conversation. A card says "Switched this agent to … (was …): you moved it".

**Covered by:** Covered. `test/ui/scenario-standalone-account-groups-flows.js`; `test/ui/scenario-standalone-account-groups-use.js`; `daemon/tests/account_groups.rs::unticking_an_agents_account_moves_it_at_its_next_turn_and_the_last_one_stays`.

---

## Usage limits and Continuity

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

---

## Starting agents

### Start an agent from New Agent
**As the owner, I** open New Agent, type a task and press Enter.
**Steps:**
1. Press ⌥⌘N, or run "Overseer: New Agent" from the command palette.
2. Pick the agent, for example Claude Code, with the agent chip.
3. Type "Say hello" and press Enter. Do the same with Codex.
**Expected:**
- The new agent opens in the Agent view in the middle, with its task as the title. Overseer chat stays on the right.
- The command palette offers New Agent as soon as Overseer is ready, also after a reload or restart.
- Next time, New Agent starts on the last agent program and repository I used.

**Covered by:** Covered. `test/ui/scenario-composer.js` (Claude Code and Codex started by keyboard; real ⌥⌘N); `test/ui/scenario-new-agent-palette.js`; `test/ui/scenario-arrangement.js`.

### Sending clears the task box at once
**As the owner, I** press Enter and see the box empty right away, with a "sent" sign.
**Steps:**
1. In New Agent, type a task and press Enter.
**Expected:**
- The box is empty within one second and stays empty.
- A "sent" sign shows within one second.
- A draft I haven't sent survives an app restart.

**Covered by:** Covered. `test/ui/scenario-composer-friction.js`; `test/ui/scenario-composer-restoration.js`.

### See why an agent can't start, with the fix
**As the owner, I** see in plain words why Start is off and what fixes it.
**Steps:**
1. In New Agent, pick a signed-out account.
2. Open the agent menu and look at a tool that is not installed.
**Expected:**
- A signed-out account shows "not signed in" with a Sign in button, and Start is off.
- A missing tool says "not installed".

**Covered by:** Covered. `test/ui/scenario-composer.js`.

### Choose the account and model
**As the owner, I** pick which account and which of its models a new agent runs on.
**Steps:**
1. Open the agent chip's Claude Code group. Under Accounts pick "Personal"; under Models pick "Opus".
2. Type a task and start it.
**Expected:**
- The menu lists every account and, for the chosen account, its own models, with "Default" first.
- The chip reads "Claude Code · Opus", and the agent runs on that account and model.
- The choice is the default next time and survives a restart.

**Covered by:** Partly — checked end to end for Claude Code and Antigravity only. For Codex the model list is shown, but no test starts a Codex agent on a picked model. `test/ui/scenario-agent-models.js`; `test/ui/scenario-standalone-antigravity.js`; `test/ui/scenario-standalone-codex-efforts.js` (the Codex list only).

### Choose the reasoning effort
**As the owner, I** pick how hard the new agent thinks.
**Steps:**
1. Open the composer's options menu, pick an effort, and start the agent.
**Expected:**
- The menu offers only the efforts that account's model supports.
- The agent runs at the chosen effort.

**Covered by:** Partly — only Antigravity is checked to run at the chosen effort. For Claude Code and Codex only the menu's list is checked. `test/ui/scenario-standalone-codex-efforts.js`; `test/ui/scenario-standalone-antigravity.js`.

### Start an agent in another repository
**As the owner, I** start an agent in a repository that is not open, without a file dialog.
**Steps:**
1. In New Agent, open the repository chip.
2. Type a path (Tab completes it) and press Enter. Type the task and press Enter.
**Expected:**
- The picker lists recent repositories. A folder that isn't a Git repository is refused in the picker.
- The new repository is added and the agent starts there.
- No folder dialog ever opens.

**Covered by:** Covered. `test/ui/scenario-composer-friction.js`.

### Pick the permission mode for new agents
**As the owner, I** choose Auto, Accept edits or Ask first, and every new agent starts in that mode, whatever tool it uses.
**Steps:**
1. Open the permission chip in the composer and choose Accept edits.
2. Start an agent and read its header.
**Expected:**
- The chip starts on Auto and offers Auto, Accept edits and Ask first.
- Every composer, and the phone, shows the same saved mode.
- The new agent's header says its mode. An agent moved from Claude Code to Codex keeps it.

**Covered by:** Partly — the test starts the agent through the daemon, not by pressing Enter in the composer. It checks the mode Overseer recorded, not the mode each tool was started with. `test/ui/scenario-standalone-permission-mode.js`.

### Use "/" commands in the first message
**As the owner, I** type "/" in New Agent's task box to see the agent's own commands.
**Steps:**
1. Pick Claude Code and type "/". Then pick Codex and type "/".
**Expected:**
- Claude Code lists its commands and skills with descriptions.
- Codex lists none and says its "/" commands run only in its own terminal, so the message goes as written.

**Covered by:** Covered. `test/ui/scenario-slash-menu.js` (last section); `test/ui/scenario-standalone-composer-slash-note.js`.

### Overseer installs the agent programs itself
**As the owner, I** never install Claude Code, Codex or OpenCode by hand.
**Steps:**
1. Start Overseer for the first time and look at each tool under Accounts.
2. Start a Claude Code agent before it is installed. If a tool failed, press Try again.
**Expected:**
- Rows say "Installing…", or "Could not be installed" with a plain reason and Try again. Overseer tries once.
- An agent started early waits ("Installing Claude Code…"), then runs.
- The agent menu shows each tool's version.

**Covered by:** Covered. `test/ui/scenario-standalone-pinned-harnesses.js`; `daemon/tests/harness_pins.rs`.

### Continue a session I began in Claude Code or Codex
**As the owner, I** pick up a conversation I started in the Claude Code or Codex terminal app.
**Steps:**
1. Run "Overseer: Open a Claude Code or Codex Session…".
2. Pick a session and choose Local or Worktree. Send a message.
**Expected:**
- The list shows this folder's sessions, newest first, with the first prompt, when, and how many messages.
- The agent opens with the earlier conversation and the line "Opened from Claude Code · 2 earlier turns above".
- The message continues the tool's own session, so the agent remembers.

**Covered by:** Partly — only a Claude Code session is opened and continued in the app. A Codex session is only listed; continuing it is checked in the daemon. `test/ui/scenario-resume-session.js`; `daemon/tests/harness_sessions.rs::g5_opening_a_codex_session_resumes_its_thread_on_the_app_server`.

---

## Working with a running agent

### Look at an agent through its tabs
**As the owner, I** open an agent and switch between Chat, Code, Diffs and Audit.
**Steps:**
1. Click an agent in the agents list.
2. Switch between the tabs.
**Expected:**
- Chat opens first.
- Code follows the file the agent is editing, at the changed line.
- Diffs shows only the changed files.
- Audit shows one short row per action, which opens to the full command, output or change.

**Covered by:** Covered. `test/ui/scenario-agent-head.js`; `test/ui/scenario-agent-opens-every-time.js`; `test/ui/scenario-standalone-owner-report.js` (Audit rows).

### Write to an agent while it works
**As the owner, I** write to an agent mid-turn: steer it, queue a message, or stop it and send.
**Steps:**
1. While it works, type and press Enter.
2. Or press Ctrl+Enter.
3. Or press ⌥Enter.
**Expected:**
- Enter sends the message into the running turn where the tool allows it. Otherwise it is queued and the chat says why.
- Ctrl+Enter queues it, shown as Queued, and sends it when the turn ends.
- ⌥Enter stops the turn and sends the message at once.

**Covered by:** Partly — no app test presses Enter while an agent works, though it is the normal way to steer; only the daemon is checked. `test/ui/scenario-parity.js` (queue and ⌥Enter, Claude Code); `daemon/tests/steer.rs` (Claude Code, Codex and OpenCode).

### Stop an agent and keep its queued messages
**As the owner, I** stop an agent and decide what happens to the messages waiting for it.
**Steps:**
1. In the agent's reply box, press Esc while it works.
2. On an agent with two queued messages, press Stop.
3. Use Send queued, Remove on one message, or Clear.
**Expected:**
- Esc stops the agent and keeps what I typed. With nothing running, Esc does nothing.
- After Stop, nothing queued is sent. The chat shows "Queue paused" with both messages in order.
- Send queued sends them in order. Remove takes out one. Clear sends nothing.

**Covered by:** Covered. `test/ui/scenario-standalone-esc-stops.js`; `test/ui/scenario-queue-pause.js`; `daemon/tests/queue_pause.rs`. Checked with Claude Code only.

### Answer a permission request
**As the owner, I** see what an agent wants to do, and allow or decline it.
**Steps:**
1. An agent in Ask first asks to run a command or write a file. Open its chat.
2. Press Allow once, Allow for this session or Decline, or type a reply.
3. Or press Shift+Tab to move the agent to Accept edits, or answer from its tile in the grid.
**Expected:**
- The card names the tool ("Claude Code asks to use Bash") and shows the whole command, or the file path.
- Allow for this session means the same tool is not asked again. An answered card shrinks to one line.
- A typed reply declines with my note as the reason.
- Codex requests are answered the same way.

**Covered by:** Covered. `test/ui/scenario-standalone-request-cards.js`; `test/ui/scenario-answer-waiting.js`; `test/ui/scenario-standalone-reply-box.js`; `test/ui/scenario-conversation.js` (Codex). A plan's "Approve the plan" and "Keep planning" buttons are shown but never pressed.

### Answer an agent's question
**As the owner, I** answer a question an agent asks, in its chat or from Overseer chat.
**Steps:**
1. The agent asks a multiple-choice question. Click an option in its chat.
2. Or click an option on the copy of the question in Overseer chat, or tell Overseer "take the first one".
**Expected:**
- The question shows with one button per option and a free-text answer.
- Overseer chat names the agent that asks.
- Any of the three answers reaches the agent and it goes on.

**Covered by:** Covered. `test/ui/scenario-standalone-agent-question.js`; `daemon/tests/agent_questions.rs`. Checked with Claude Code only.

### Rewind or fork from an earlier message
**As the owner, I** undo an agent's work back to one of my messages, or start a copy from there.
**Steps:**
1. On one of my messages, choose Rewind to here and confirm.
2. Or choose Fork from here.
**Expected:**
- The confirmation lists every file that goes back.
- After Rewind the files are as they were before that message, the message is back in the reply box, and the chat says how many files were put back.
- Fork makes "<title> (fork)" in its own worktree. The original is untouched.

**Covered by:** Covered. `test/ui/scenario-rewind-fork.js`; `daemon/tests/rewind_fork.rs`. Checked with Claude Code only.

### A quiet chat
**As the owner, I** read an agent's chat without error noise.
**Steps:**
1. Stop a turn halfway. Let another turn fail. Let the tool shorten its conversation (compact it).
**Expected:**
- A stopped turn reads "Stopped", with no empty error card.
- A failed turn shows its reason once.
- A compaction shows one "Conversation compacted" card with only what the tool reported.

**Covered by:** Covered. `test/ui/scenario-endings.js`; `test/ui/scenario-standalone-compaction-notice.js` (Claude Code and Codex).

### Use the agent like its own terminal app
**As the owner, I** use "/" commands, models, images and file mentions in an agent's reply box, as I would in Claude Code or Codex.
**Steps:**
1. Type "/", pick a command, and send.
2. Pick a model, an effort or a permission mode for this message.
3. Paste an image, type "@READ" and pick README.md, and send.
4. Press Up in the empty box.
**Expected:**
- "/" lists the tool's commands, and the message reaches the tool exactly as typed.
- The model, effort and mode apply to that message.
- The image and the file reach the agent. Up brings back my last message.
- The chat shows how full the context is.

**Covered by:** Partly — checked for Claude Code only. For Codex, nothing checks that a model, effort, image or file mention reaches it. `test/ui/scenario-slash-menu.js`; `test/ui/scenario-chat-models.js`; `test/ui/scenario-parity.js`; `test/ui/scenario-standalone-reply-box.js`.

---

## Real agent programs

The stories above run with scripted stand-ins. These check that the real programs work.

### A real Claude Code agent works end to end
**As the owner, I** run a real Claude Code agent on my login.
**Steps:**
1. Start a small Claude Code task. Allow its request, send a follow-up and stop a turn.
**Expected:**
- The request waits for me, the allowed edit lands, the follow-up works and Stop interrupts.

**Covered by:** Needs the owner/live. `test/ui/scenario-claude-live.js`, `test/ui/scenario-conversation-live.js`, `test/ui/scenario-live-gatej.js` (all LIVE).

### A real Codex agent works end to end
**As the owner, I** run a real Codex agent on my ChatGPT login.
**Steps:**
1. Start a small Codex task. Allow one command, deny another, and send a follow-up.
**Expected:**
- Allow, deny and stop behave as in Codex, and edits land in the worktree.

**Covered by:** Needs the owner/live. `test/ui/scenario-codex-approval.js`, `test/ui/scenario-codex-follow.js`, `test/ui/scenario-codex-live.js`, `test/ui/scenario-merge.js` (all LIVE). The normal run replays recorded Codex output.

### A real Antigravity agent works end to end
**As the owner, I** run an Antigravity agent on this Mac's sign-in.
**Steps:**
1. Start a task in Ask first. Allow its edit, deny its command, and send a follow-up.
**Expected:**
- The allowed edit happens, and the follow-up remembers the first turn.

**Covered by:** Needs the owner/live. `test/ui/scenario-standalone-antigravity-live.js` (LIVE). The normal run replays recorded sessions in `test/ui/scenario-standalone-antigravity.js`.

### A real OpenCode agent works end to end
**As the owner, I** run an OpenCode agent on a local model.
**Steps:**
1. Add a local-models account, start an OpenCode task, follow its edits, send a follow-up and stop it.
**Expected:**
- It works in its own worktree, Follow moves across files, and the follow-up and stop work.

**Covered by:** Partly — the test runs the real `opencode` program against a stand-in model, but only when `opencode` is installed on the Mac, and it starts the agent through an older menu flow. A real local model is tested only by `test/local/opencode-serve-live.js`, which the run skips. `test/ui/scenario-main.js`; `daemon/tests/local_runs.rs`.

---

## Overseer's chat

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

---

## Overseer watching over agents, and goals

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

---

## The agents list

### Agents grouped by repository, children under their parent
**As the owner, I** see every agent under its repository, with the agents it started nested under it.
**Steps:**
1. Start agents in shop-api and web-app. One of them starts child agents.
2. Look at the list on the left.
**Expected:**
- Each repository is a group with its agents under it. Children sit one level under their parent.
- Each row has a plain icon and a status mark: done and not reviewed, reviewed, needs you, failed, working.
- Arrow keys move through the rows and fold or open them.

**Covered by:** Covered. `test/ui/scenario-sidebar.js`; `test/ui/scenario-center.js`.

### Needs you at the top
**As the owner, I** see the agents waiting for my answer first.
**Steps:**
1. Two agents ask for permission while others work, finish or fail.
2. Look at the top of the list and at the status bar.
**Expected:**
- "Needs you" is the first group, with a plain count (2), listing only agents that wait for me, each with what it asks ("Approve").
- The status bar shows the same count.
- A program stuck at a prompt such as "Continue? [y/N]" also lands in Needs you.

**Covered by:** Partly — permission requests are checked in the list. A program stuck at a prompt is checked only in the daemon. `test/ui/scenario-sidebar.js`; `test/ui/scenario-review-at-top.js`; `test/ui/scenario-keyboard.js`; `daemon/tests/needs_you_requests.rs::a_prompt_with_no_line_end_needs_you_and_your_reply_goes_on`.

### To review: finished work I haven't looked at
**As the owner, I** see which finished agents I haven't reviewed, and the mark goes when I open one.
**Steps:**
1. Three agents finish. Look under Needs you, and click one agent in To review.
**Expected:**
- "To review" sits right under Needs you, with a count, newest first.
- Each repository row says how many of its agents are left to review.
- Clicking a row opens that agent and clears only its mark. When none are left, the group goes away.
- Opening a child agent keeps its parent's mark. Opening the Agent grid marks nothing reviewed.

**Covered by:** Covered. `test/ui/scenario-review-at-top.js`; `test/ui/scenario-review-marks.js`; `test/ui/scenario-child-review-mark.js`.

### Clicking an agent opens it every time, and nothing else moves
**As the owner, I** click an agent and it shows in the middle, without the layout changing.
**Steps:**
1. Click an agent. Close its Agent view. Click it again.
2. Click two agents quickly.
3. While Overseer starts an agent on its own, keep typing in Overseer's chat.
**Expected:**
- The agent opens in the middle every time. The widths don't change.
- Two quick clicks end on the second agent.
- An agent whose files can't be read shows its title and one plain sentence.
- An agent Overseer starts doesn't take over the view or the keyboard.

**Covered by:** Covered. `test/ui/scenario-agent-opens-every-time.js`; `test/ui/scenario-own-layout.js`.

### Search and filter the list
**As the owner, I** find an agent by any word I remember, or show only one kind of agent.
**Steps:**
1. With 300 agents, click Search Agents and type a title, a word from the prompt or output, a file, a repository, an account or a status.
2. Clear the search.
3. From the "…" menu choose Filter Agents… and pick a status.
**Expected:**
- The matches show in under 200 ms, and the header says "N matches".
- Clearing the search brings the whole list back, with the same agent selected.
- The filters are All, Working, Needs you, To review, Done and Failed.
- An empty result says why, with a Show All Agents button.

**Covered by:** Partly — only the Failed filter is applied in a test, and it is opened by its command rather than the "…" menu. `test/ui/scenario-sidebar-search.js`; `test/ui/scenario-search-empty-state.js`; `test/ui/scenario-history.js`.

### Stop or archive an agent from its row
**As the owner, I** stop or put away an agent from its row, without hitting the wrong row.
**Steps:**
1. Point at a working agent's row and click Stop.
2. Point at a finished agent's row and click Archive, or press ⌘⌫.
3. Click again without moving the mouse.
4. Show the Archived group and click Restore.
**Expected:**
- A stopped agent moves to To review at once. An archived agent's row goes at once.
- The second click does nothing to the row that slid under the mouse.
- Restore puts the agent back under its repository.

**Covered by:** Covered. `test/ui/scenario-row-guard-stop.js`; `test/ui/scenario-row-guard-archive.js`; `test/ui/scenario-sidebar.js`.

### Collapse All keeps what waits for me in sight
**As the owner, I** fold the whole list without hiding the agents that need me.
**Steps:**
1. With an agent in Needs you and one in To review, click Collapse All.
**Expected:**
- Repositories fold. Needs you and To review stay open.

**Covered by:** Covered. `test/ui/scenario-collapse-keeps-needs.js`.

### Hundreds of finished agents stay tidy
**As the owner, I** keep months of agents without the list becoming a wall.
**Steps:**
1. Have 300 finished agents.
2. Run Clean Up Archived Worktrees with three archived agents, one with uncommitted work.
3. Set an age after which finished agents are archived.
**Expected:**
- Search still answers in under 200 ms.
- Clean-up removes only clean worktrees and asks again before discarding uncommitted work. Branches are kept.
- Agents older than the chosen age are archived by themselves.

**Covered by:** Covered. `test/ui/scenario-history.js`.

### Open an agent to the side, or drag it into the middle
**As the owner, I** look at an agent's chat beside the rest, or drag an agent into the middle to open it.
**Steps:**
1. Right-click an agent and choose Open to the Side.
2. Drag another agent's row into the middle of the window.
**Expected:**
- Open to the Side opens that agent's chat in its own window. Overseer's chat stays put. Send back returns it.
- The dragged agent opens in the Agent view, and nothing else moves.

**Covered by:** Covered. `test/ui/scenario-open-to-side-way-back.js`; `test/ui/scenario-dragout.js`.

### Pin an agent to the grid
**As the owner, I** pin an agent so it is always first in the Agent grid.
**Steps:**
1. Click Pin to Grid on an agent's row. Open the grid, reload, then Unpin from the tile.
**Expected:**
- The pinned agent is the first tile, and stays pinned after a reload.
- Unpinning updates the row, and the agent goes back to its normal place.

**Covered by:** Covered. `test/ui/scenario-dragout.js`; `test/ui/scenario-sidebar.js`.

### Work through Needs you with the keyboard
**As the owner, I** go through everything waiting on me without the mouse.
**Steps:**
1. Press ⌥⌘J to go to the next agent that needs me. Press ⌥⌘Y to allow or ⌥⌘⌫ to deny.
2. Keep pressing ⌥⌘J. Press ⌥⌘A to switch agents and ⌥⌘. to stop one.
**Expected:**
- ⌥⌘J opens the next waiting agent's chat. ⌥⌘Y and ⌥⌘⌫ answer it, and the agent goes on.
- After that, ⌥⌘J visits the agents to review, and each visit clears its mark.
- ⌥⌘A opens a searchable agent list. ⌥⌘. stops the chosen agent.

**Covered by:** Covered. `test/ui/scenario-keyboard.js` (real key presses).

---

## The Agent grid

### See up to nine agents at once
**As the owner, I** watch many agents at once, nine to a page.
**Steps:**
1. With 12 agents, press ⌥⌘G or the grid button.
**Expected:**
- Nine tiles show, with "Page 1 of 2 · 12 agents".
- Each tile is the real Agent view, with its tabs, updating live.
- Opening the grid starts nothing and marks nothing reviewed.

**Covered by:** Covered. `test/ui/scenario-agent-grid.js`; `test/ui/scenario-grid-live.js`; `test/ui/scenario-grid-entry.js`; `test/ui/scenario-grid-workspace.js`.

### Act on an agent from its tile
**As the owner, I** answer, stop or message an agent without leaving the grid.
**Steps:**
1. Click Allow in one tile and Deny in another.
2. Press Stop in a working tile.
3. Type a reply in two tiles and send each.
**Expected:**
- Each answer, stop and reply reaches only its own agent. Drafts in other tiles stay.

**Covered by:** Covered. `test/ui/scenario-grid-live.js`.

### Sort, filter and page through the grid
**As the owner, I** narrow the grid to what I care about and page through the rest.
**Steps:**
1. Sort by name, type a word in the filter, pick a status, and go to the next page and back.
**Expected:**
- The filter keeps only matching agents, and Clear filters brings all back.
- Going back a page restores each tile's tab, file, scroll position and draft.
- Sort, filter and page survive a reconnect and a reload.

**Covered by:** Partly — the status filter is checked only in a browser render of the grid, not in the app. `test/ui/scenario-agent-grid.js`; `test/ui/scenario-grid-navigation.js`; `test/browser/grid.js`.

### Open an agent from the grid and come back
**As the owner, I** open one tile full size and come back to the grid as I left it.
**Steps:**
1. On page 2, with a filter and a sort, open a tile's agent.
2. Work in it, then press ⌥⌘G.
**Expected:**
- The agent opens in the Agent view. Overseer's chat and its draft stay.
- Back in the grid: the same page, filter, sort, tile tabs and drafts.

**Covered by:** Covered. `test/ui/scenario-grid-navigation.js`; `test/ui/scenario-agent-grid.js`; `test/ui/scenario-grid-live.js`.

### Closing the grid puts the keyboard back
**As the owner, I** close the grid and keep typing where I was.
**Steps:**
1. Open the grid from the list's header, then close it.
**Expected:**
- The keyboard is in the Agent view or Overseer's chat, never nowhere.

**Covered by:** Covered. `test/ui/scenario-grid-close-focus.js`; `test/ui/scenario-agent-grid.js`; `test/ui/scenario-view-navigation-order.js`.

### The grid with no agents
**As the owner, I** open the grid when nothing runs and get a way to start one.
**Steps:**
1. Open the grid with no agents and press New agent. Later, archive the last agent shown.
**Expected:**
- An empty grid with a New agent button. Nothing starts by itself.
- New agent goes to Overseer's chat with my draft kept.
- Archiving the last agent leaves an empty grid, and restoring it brings it back.

**Covered by:** Covered. `test/ui/scenario-grid-entry.js`; `test/ui/scenario-agent-grid.js`.

---

## Reviewing and landing changes

### See what an agent changed
**As the owner, I** open an agent's Diffs and see every file it changed since its task started.
**Steps:**
1. Open an agent and click Diffs.
2. Click Latest run, Entire worktree, then Since task start.
**Expected:**
- Diffs opens on "Since task start" and lists every changed file, including ones the agent committed and new untracked files.
- Latest run shows only the last turn's files. Entire worktree shows the agent's branch against where it started.
- Deleted and renamed files read clearly. An agent with no changes says so.

**Covered by:** Covered. `test/ui/scenario-review-compare.js`; `test/ui/scenario-review-merge.js` (sections 1 and 5); `daemon/tests/review_merge.rs`.

### Accept or reject each change
**As the owner, I** accept or reject each change, or a whole file, in Diffs.
**Steps:**
1. Turn on Hide accepted. Click Reject on one change, Accept on another, and Accept file or Reject file on a file.
**Expected:**
- Reject puts back only that change on disk. Other changes stay.
- Accept writes nothing. It hides the change and lowers "N left to review".
- If the agent writes the same lines during my click, the agent's text is kept.
- ⌘Z and ⇧⌘Z undo and redo. Marks survive a reload.

**Covered by:** Covered. `test/ui/scenario-hunks.js` (worktree and own-checkout agents, races, reload); `test/ui/scenario-review-compare.js`; `test/ui/scenario-review.js`; `test/ui/scenario-review-typing.js` (real keys).

### Hide accepted
**As the owner, I** switch between everything the agent changed and only what I haven't accepted yet.
**Steps:**
1. Turn on Hide accepted, accept some changes, turn it off, and reload.
**Expected:**
- Off (the default) shows every change, read only.
- On hides accepted changes, shows Accept and Reject, and reads "N left to review".
- The choice is kept per worktree after a reload, and in the popped-out Agent view.

**Covered by:** Covered. `test/ui/scenario-review-hide-accepted.js`.

### Edit in the review while the agent works
**As the owner, I** type into an agent's file in Diffs, or in Code's Manual Edit, and save it, without losing my edit when the agent writes the same file.
**Steps:**
1. In Diffs, type into a changed line and click Save your edits (or ⌘S).
2. In Code, use Manual Edit (⌥⌘E), type and press ⌘S.
3. Leave an edit unsaved while the agent writes the same line, then reload.
**Expected:**
- Saving writes my text to that agent's worktree only.
- When the agent writes the same line, both versions are kept and my draft is not overwritten.
- After a reload, the draft is back.
- A file that leads outside the folder through a link can't be edited.

**Covered by:** Covered. `test/ui/scenario-review.js` (the agent's write is a scripted write to disk); `test/ui/scenario-review-typing.js` (real keystrokes); `test/ui/scenario-review-files.js`.

### Follow the agent in the Code tab
**As the owner, I** watch the Code tab open each file the agent edits, at the lines it changed.
**Steps:**
1. Open a working agent and click Code, with Follow on.
**Expected:**
- Code opens each edited file in order, with the changed lines in view, and ends on the last edit.
- Follow follows only the agent I opened.
- A tool that reports only files on disk says so.

**Covered by:** Covered. `test/ui/scenario-follow-fast.js` (12 fast edits); `test/ui/scenario-follow.js`; `test/ui/scenario-review.js`; `test/ui/scenario-follow-attribution.js`.

### Follow pauses when I scroll, and resumes when I ask
**As the owner, I** scroll or pick a file, and Follow stops moving the view until I resume it.
**Steps:**
1. While following, scroll the Code view or pick a file.
2. Reload the app, then click Resume.
**Expected:**
- Follow pauses and keeps my file and place, even after a reload, and shows Resume.
- While paused, the view stays put as the agent keeps editing.
- Resume goes back to the agent's latest edit.

**Covered by:** Partly — no test checks that a paused Code view stays put while the agent keeps editing (the pause is tested after the agent has finished). Diffs staying put is checked. `test/ui/scenario-place.js`; `test/ui/scenario-follow.js`.

### The review stays readable at any width and beside the chat
**As the owner, I** read a review in a narrow or wide window, with the agent's chat beside it.
**Steps:**
1. Resize the window to 900, 1280 and 1600 px in Overseer Dark and Overseer Light.
2. Narrow the agent's chat beside the review to 640, 480 and 360 px.
**Expected:**
- Headers stay on one line, no button covers code, and nothing spills sideways.
- The chat stays readable and its reply box fits.

**Covered by:** Covered. `test/ui/scenario-review-width.js`; `test/ui/scenario-narrow-chat.js`.

### Merge an agent's work into main
**As the owner, I** merge an agent's finished work from its chat or its review.
**Steps:**
1. Click Merge into main in the agent's chat or in Diffs.
2. Read the files, edit the message, choose Squash, Merge commit or Rebase, and confirm.
**Expected:**
- One confirmation lists the files that will land, shows untracked files apart, says Git hooks will run, and proposes a message from the agent's own summary.
- Squash lands one commit with my message. The pre-commit hook runs.
- Afterwards the chat, the list, the grid tile and the review read "Merged into main (abc1234)", and the chat offers Clean up.
- Nothing merges unless I confirm. A target checkout with uncommitted changes is refused.

**Covered by:** Covered. `test/ui/scenario-review-merge.js` (sections 2 to 3b); `daemon/tests/review_merge.rs`; `daemon/tests/protocol.rs::ac44_refuses_dirty_target_active_runs_and_current_checkout_tasks`. The refusal is shown in the app only by the LIVE `test/ui/scenario-merge.js`.

### A merge that hits conflicts
**As the owner, I** see a merge stop on conflicts and cancel it safely.
**Steps:**
1. Merge an agent whose change conflicts with main, and confirm. Click Cancel merge.
**Expected:**
- The chat says "Merge stopped: conflicts in a.txt" with Finish merge and Cancel merge. Main is untouched.
- Cancel puts the worktree back exactly as it was.

**Covered by:** Covered. `test/ui/scenario-review-merge.js` (section 4); `daemon/tests/review_merge.rs::ac243_cancel_restores_the_pre_merge_worktree_and_open_pr_refuses_mid_merge`. Finishing the merge with the agent's help is checked only in the daemon and the LIVE `test/ui/scenario-merge.js`.

### Open a pull request
**As the owner, I** open a GitHub pull request for an agent's work, using my own Git and GitHub sign-in.
**Steps:**
1. Click Open PR in the agent's chat. Check the files and the message, and confirm.
**Expected:**
- Open PR shows only for an agent with changes, in a repository on GitHub. Without a remote, I get Merge into main and Publish to GitHub instead.
- Overseer commits, pushes and opens the pull request with no attribution line, then says "Pull request #42 is open". Opening again reuses it.
- If the GitHub tool is missing or signed out, one plain sentence says what to run, and nothing is pushed.

**Covered by:** Covered. `test/ui/scenario-pr.js` (a stand-in GitHub tool and a local repository stand in for GitHub); `test/ui/scenario-standalone-open-pr-work.js`; `test/ui/scenario-review-merge.js`.

### Clean up an agent's worktree
**As the owner, I** remove a finished agent's worktree without losing work by accident.
**Steps:**
1. After merging, click Clean up in the agent's chat, or choose Clean Up Worktree….
**Expected:**
- A worktree with a running agent can't be removed.
- Uncommitted work is removed only after I confirm.
- The branch is kept. My own checkout is never removed.

**Covered by:** Partly — no app test clicks Clean up or Clean Up Worktree… for one agent; that is checked only in the daemon. Cleaning up all archived worktrees is checked in the app. `daemon/tests/protocol.rs::ac24_cleanup_reports_and_preserves_until_confirmed`; `test/ui/scenario-history.js`.

---

## Projects, worktrees and files

### An agent gets its own worktree, or works in my checkout
**As the owner, I** start an agent in its own worktree, or in my own folder.
**Steps:**
1. In New Agent, leave Worktree ticked (the default) and start an agent.
2. Start another with Worktree unticked.
**Expected:**
- The ticked agent works in its own copy. Files listed in `.worktreeinclude` are copied in, and the repository's setup command runs first, shown in Chat and Audit.
- A failing setup holds the agent with Continue without it, Run it again and Stop the agent.
- The unticked agent edits my folder directly, and New Agent remembers that choice for the repository.
- My own uncommitted work there is kept.

**Covered by:** Covered. `test/ui/scenario-worktree-setup.js`; `daemon/tests/worktree_setup.rs`; `daemon/tests/protocol.rs::ac22_current_checkout_preserves_preexisting_work`.

### A new worktree starts from the latest main
**As the owner, I** expect a new worktree to start from the remote's latest main, without my own branches moving.
**Steps:**
1. Start a worktree agent where the remote's main is ahead of mine.
**Expected:**
- The worktree starts at the remote's latest commit, and my branches don't move.
- Offline or with no remote, it starts from my local branch and the chat says so.

**Covered by:** Partly — checked only in the daemon; no app test checks the note in the chat. `daemon/tests/worktree_base.rs`.

### A project is the repository
**As the owner, I** see each repository once in the list, with all its agents, even ones in its worktrees.
**Steps:**
1. Start an agent in a repository. Open a Claude Code session from one of its worktrees. Start an agent inside that worktree.
**Expected:**
- The list shows one project named after the repository, with all three agents.

**Covered by:** Covered. `test/ui/scenario-worktree-session-project.js`; `daemon/tests/find_repos.rs`.

### Agents' folders are trusted without questions
**As the owner, I** am asked at most once per repository whether to trust it, and never about an agent's worktree.
**Steps:**
1. Start an agent in a repository the app has never opened, then a second one there.
2. Open an unrelated folder by hand.
**Expected:**
- The one question names the repository, not the worktree. The second agent causes none.
- A folder opened by hand still opens in Restricted Mode.

**Covered by:** Covered. `test/ui/scenario-agent-folder-trust.js`.

### Find a file (⌘T)
**As the owner, I** press ⌘T to find a file in the agent I'm viewing, or in every agent.
**Steps:**
1. In an agent's Code or Diffs, press ⌘T, type part of a name and press Enter.
2. Press ⌘T in Overseer's chat, type a name, and pick which agent's copy to open.
**Expected:**
- In an agent, ⌘T searches only its worktree, and the file opens in its Code.
- Elsewhere, ⌘T searches every agent. A file several agents have is one row that names them.
- No plain editor opens, and the three pieces stay put.

**Covered by:** Covered. `test/ui/scenario-standalone-find-files.js` (real ⌘T and typing).

### An agent whose folder was deleted
**As the owner, I** open an agent whose worktree I deleted and see its history, with a way to remove it.
**Steps:**
1. Delete an agent's folder. Click the agent, look at its grid tile, and click Remove agent.
**Expected:**
- Its chat shows its history and "Its folder was deleted", with Remove agent in place of the reply box. No raw error.
- No turn can start for it.
- Remove agent archives it.

**Covered by:** Covered. `test/ui/scenario-agent-opens-every-time.js` (sections 3 and 7); `daemon/tests/deleted_folder.rs`.

### A project whose folder moved or is gone
**As the owner, I** keep my project and its agents when I move or delete a repository's folder.
**Steps:**
1. Move a repository's folder and restart Overseer. Or delete it.
**Expected:**
- A moved folder is found again as the same project, with its agents.
- A missing folder keeps its project, marked as missing.

**Covered by:** Partly — checked only in the daemon; no app test checks what the list shows. `daemon/tests/projects.rs`.

### Ask Overseer to find and add a repository
**As the owner, I** ask Overseer to find a checkout on this Mac by name and add it.
**Steps:**
1. In Overseer's chat, ask it to find "shop-api" and add it.
**Expected:**
- Overseer lists matching checkouts, leaving out copies and its own worktrees.
- The chosen one becomes a project.

**Covered by:** Partly — the daemon's search is checked directly; no app test goes through Overseer's chat. `daemon/tests/find_repos.rs`.

---

## Mods and skills

Mods are add-ons that change how agents work, such as extra instructions, tools or skills.

### Open Mods
**As the owner, I** open Mods from the small button beside the Agent grid button.
**Steps:**
1. Click the Mods button. Click it again, then close the window.
**Expected:**
- Mods opens in its own Mac window, and opening it again reuses that window.
- My unsent Overseer chat draft is kept.
- One list, built-in mods included. Each row has a name, a line, where it applies and one switch.

**Covered by:** Covered. `test/ui/scenario-standalone-tool-windows.js`; `test/ui/scenario-mods.js`; `test/ui/scenario-standalone-design-review.js`.

### Install a mod from the catalog
**As the owner, I** preview a mod, see exactly what it adds, and install it after confirming. It stays off until I turn it on.
**Steps:**
1. In Mods, open a catalog mod such as Caveman and click Preview.
2. Click Install after confirmation… and confirm.
**Expected:**
- The preview shows the exact pinned text or files, and installs nothing.
- After installing, the card shows the version and the mod is still off.
- Catalog mods show their GitHub source and pinned commit.

**Covered by:** Covered. `test/ui/scenario-mods.js`; `test/ui/scenario-clear-prose.js`; `test/ui/scenario-less-tool-noise.js`; `daemon/tests/mods.rs::install_is_not_enable_and_requires_confirmation`.

### Add a mod from GitHub
**As the owner, I** paste a GitHub address and install that mod, pinned to an exact commit.
**Steps:**
1. In the Mods menu, choose Install from GitHub… and paste `github.com/owner/repo@v1.0.0`. Preview and confirm.
**Expected:**
- The mod is pinned to the commit the tag names, and later upstream changes don't change it.
- Links, submodules and missing versions are refused.

**Covered by:** Partly — no app test uses Install from GitHub…; only the daemon is checked, with a local stand-in for GitHub. `daemon/tests/mods_github.rs`.

### Turn a mod on or off, and choose where it applies
**As the owner, I** switch a mod on for my agents, for Overseer, or for one repository or one agent.
**Steps:**
1. Click a mod's switch. Then open the row and use the switches under "Where it applies".
**Expected:**
- The row switch turns the mod on for all agents, and the row reads "On: All agents".
- Overseer has its own switch, separate from the agents'.
- Turning it off mid-turn changes only the next turn and shows "Pending next turn".
- Two clashing style mods can't both be on, and the app says so.

**Covered by:** Partly — the app offers only the Agents and Overseer switches. The form for one repository or one agent exists in the code (`bindingForm` in `extension/media/mods-panel.js`) but nothing opens it, so those choices are checked only in the daemon. `test/ui/scenario-mods.js`; `test/ui/scenario-clear-prose.js`; `daemon/tests/mods_bindings.rs`.

### A mod reaches the agent's turn, and I can see it did
**As the owner, I** turn on a mod and see that the agent's next turn got it.
**Steps:**
1. Turn on a mod and start an agent.
2. Open "Applied to a turn" in Mods, or click the mods line in the agent's chat header.
**Expected:**
- The next turn carries the mod's exact text. Turned off, the next turn is unchanged.
- The Applied view names the exact version and text.
- A tool the mod doesn't support is shown as unsupported.

**Covered by:** Covered. `test/ui/scenario-mods.js`; `test/ui/scenario-clear-prose.js`; `test/ui/scenario-less-tool-noise.js`; `daemon/tests/mods_delivery.rs`. Whether a real model follows the mod is only in `daemon/tests/mods_live.rs` (LIVE).

### Each tool's own settings as built-in mods
**As the owner, I** see Claude Code, Codex and OpenCode settings in Mods, and can turn my own tool settings off for agents.
**Steps:**
1. Open "Claude Code settings" in Mods. Turn it off and start an agent. Turn it back on.
**Expected:**
- Each built-in lists the files it reads. It can't be removed and never writes those files.
- With it off, the next agent starts without my own settings.
- The agent's header says "Claude Code settings off".

**Covered by:** Partly — only Claude Code's switch is used and its start checked. Turning off Codex or OpenCode settings is not checked. `test/ui/scenario-builtin-mods.js`; `daemon/tests/mods_builtin.rs`.

### Update a mod
**As the owner, I** see "Update available" when a mod's author pushes a new version, preview it, and accept or leave it.
**Steps:**
1. Open Mods after the author pushed a new commit. Click Preview update, then accept.
**Expected:**
- The card shows "Update available". The preview shows the change.
- Nothing changes until I accept. Accepting moves only that mod's pin.

**Covered by:** Partly — the app test stops at the preview; accepting is checked only in the daemon. `test/ui/scenario-mods-update.js`; `daemon/tests/mods_github.rs`; `daemon/tests/mods_source_updates.rs`.

### Install a mod that needs a build
**As the owner, I** install a mod that needs an npm package, and Overseer builds it safely.
**Steps:**
1. Install a mod whose recipe has a build step, and look at its card.
**Expected:**
- Overseer builds it with its own pinned package tool. A tampered package or a serious security warning is refused.
- The card shows what was built.

**Covered by:** Partly — in the app test the mod is installed through the daemon, and only the card's build line is checked. `test/ui/scenario-mods-build.js`; `daemon/tests/mods_build.rs`.

### Compare mods
**As the owner, I** run the same task with and without some mods and compare cost, tokens and results.
**Steps:**
1. In the Mods menu choose Compare Mods, fill in the form and start. Open an arm's evidence.
**Expected:**
- Four runs (no mods, each mod, both) on the same commit and prompt. The report shows cost, tokens and errors, and never my private prompt or account.
- Cancelling stays cancelled.

**Covered by:** Partly — the finished comparisons shown in the app are written straight into storage; the one started from the form runs only its first arm before it is cancelled. `test/ui/scenario-mods-compare.js`; `daemon/tests/mods_compare.rs`.

### Give agents a skills library
**As the owner, I** install a skills library and turn it on, so my agents get those skills the way each tool expects.
**Steps:**
1. Preview and install a skills library, switch it on, and start an agent.
**Expected:**
- Before installing, the card lists the skills and which tools support them.
- Switched on, the next turn gets the skills natively in Claude Code, Codex and OpenCode, not pasted into the prompt.
- Switched off, the next turn has none.

**Covered by:** Partly — the app test turns the library on and off but starts no agent; delivery to a turn is checked in the daemon. `test/ui/scenario-tstack-library.js`; `test/ui/scenario-mods-compare.js`; `daemon/tests/mod_skills_delivery.rs`.

---

## Notifications and the menu bar

### A Mac notification when an agent needs me, finishes or fails
**As the owner, I** hear about it when Overseer is not in front, and not when I'm looking at it.
**Steps:**
1. Switch to another app. One agent asks for permission, one finishes, one fails.
**Expected:**
- One notification each, naming the agent and repository, for example "Needs your permission to use Write · shop-api". No repeats.
- None while Overseer is in front.
- Settings can turn off each kind.

**Covered by:** Partly — no test shows a real macOS notification; a log stands in for it, and leaving the app is simulated. The per-kind settings are checked only in the daemon. `daemon/tests/notices.rs`; `test/ui/scenario-notify-agents.js`; `test/ui/scenario-review-at-top.js`.

### Click a notification to open that agent
**As the owner, I** click a notification and land on that agent's chat.
**Steps:**
1. Click the notification for a failed agent.
**Expected:**
- Overseer opens that agent's chat, with no "Allow … to open this link?" question.
- Overseer's chat and its draft stay as they were.

**Covered by:** Partly — no test clicks a real notification; the tests open the same link directly. `test/ui/scenario-notify-agents.js`; `test/ui/scenario-notify.js`.

### What an agent needs shows inside its chat, not as a pop-up
**As the owner, I** see what an agent needs inside its own chat, never as a stray pop-up.
**Steps:**
1. An agent asks for permission while I'm in Overseer's chat. Open its chat and click Allow once.
**Expected:**
- No pop-up appears.
- The request is a card in the agent's chat with Allow once and Deny, styled like the other cards.
- Answering it lets the agent finish.

**Covered by:** Covered. `test/ui/scenario-notify-agents.js`; `test/ui/scenario-standalone-notices.js`.

### Overseer in the Mac's menu bar
**As the owner, I** see and answer what waits on me from the menu bar, without opening the window.
**Steps:**
1. Click Overseer in the menu bar. Press Allow once or Deny on a waiting request, and pick an agent under To review.
2. Stop the daemon and click the item again.
**Expected:**
- A summary such as "3 working · 1 to review", then Needs you, To review and the repositories.
- The answers reach the agent. Picking an agent opens Overseer at it.
- With the daemon stopped, the item says so and Start Overseer brings it back.

**Covered by:** Partly — the normal run checks only what the daemon gives the menu and the answers it takes. The real menu is checked only by ON SCREEN tests, which the normal run skips. `daemon/tests/menubar.rs`; `test/ui/scenario-menubar.js` and `test/ui/scenario-menubar-review.js` (ON SCREEN).

---

## Voice and audio

The voice tests use a simulated listener: the spoken words are typed in by the test, and sounds go to a log.

### Turn on Audio Mode and hear agent cues
**As the owner, I** turn on Audio Mode so I hear when an agent starts, finishes or needs me.
**Steps:**
1. In the agents list's "…" menu, choose Audio Mode… and turn it on.
2. Let agents start, finish and ask for permission.
**Expected:**
- It is off on a new install.
- Each event plays its cue once. Two agents needing me at once make one cue.
- Cues still play with the app closed.

**Covered by:** Covered. `test/ui/scenario-audio.js`; `daemon/tests/audio.rs`.

### Choose a voice pack
**As the owner, I** choose what Audio Mode sounds like: Overseer's tones, the System voice, or a pack from a folder.
**Steps:**
1. Open the Voice pack window. Choose System voice, or add a pack folder, and press Play on a line.
**Expected:**
- Overseer's tones are the default. System voice speaks the lines with the Mac's voice.
- A folder pack shows its own name. A partial pack says which events it covers; the rest use Overseer's tones.
- No folder paths show, and voice packs never appear in Mods.

**Covered by:** Covered. `test/ui/scenario-standalone-voice-pack.js`; `test/ui/scenario-audio.js`; `daemon/tests/voice_packs.rs`.

### Turn on Voice Mode and see that Overseer is listening
**As the owner, I** turn on Voice Mode and see clearly that it hears me.
**Steps:**
1. Click the microphone beside Send in Overseer's chat. Speak. Click it again.
**Expected:**
- The chat becomes the voice view, with the Overseer mark on top and the same cards below. The status bar says Listening.
- The mark moves with my voice, never with typing or noise. Muted shows a mute sign.
- Turning it off returns to the chat, and nothing else opens.

**Covered by:** Covered. `test/ui/scenario-voice-turn-on.js`; `test/ui/scenario-one-view.js`; `test/ui/scenario-voice.js`; `test/ui/scenario-overseer-face.js`; `daemon/tests/voice.rs`.

### Talk to Overseer by voice
**As the owner, I** speak requests: start work, follow an agent, redirect it or stop it.
**Steps:**
1. With Voice Mode on, say "Overseer, someone should write the notes."
2. Say "Follow the notes agent.", "Tell the notes agent to keep it short.", "Stop the notes agent."
**Expected:**
- Each request becomes a card with my words and the exact text the agent got.
- An agent starts, Follow shows it, the redirect waits for the end of its turn, and Stop interrupts it.
- A permission answered by voice can be cancelled for a moment.

**Covered by:** Covered. `test/ui/scenario-zero-friction.js`; `test/ui/scenario-voice.js`; `test/ui/scenario-one-view.js`; `daemon/tests/voice.rs`.

### Pick Overseer's speaking voice
**As the owner, I** choose the Mac voice Overseer speaks with, and whether to filter noise and lower other audio.
**Steps:**
1. In the voice settings, pick a voice and press Preview. Toggle "Filter out noise" and "Lower other audio while Overseer speaks".
**Expected:**
- The best installed voice is picked by default, and the choice is kept.
- With the filter on, desk taps don't move the mark.

**Covered by:** Covered. `test/ui/scenario-voice.js`.

### Voice and cues work by ear, with a real microphone
**As the owner, I** hear the cues and speak to Overseer for real.
**Steps:**
1. Use Audio Mode and Voice Mode with real speakers and a real microphone.
**Expected:**
- The cues sound right, real speech is understood, and Overseer's voice is worth listening to.

**Covered by:** Needs the owner/live. `test/ui/listen-audio.js` (a guided listening session); `daemon/tests/voice_live.rs` (paid, run by hand).

---

## Swarm

Swarm runs one director agent and many workers on a backlog. Its setting is still labelled "Unfinished", but the app turns it on by default.

### Start a swarm
**As the owner, I** start a swarm on a backlog, on the accounts I allow.
**Steps:**
1. In the agents list, choose Start Swarm….
2. Pick whether it may change code, the backlog and the accounts, and confirm.
**Expected:**
- The confirmation reads back the scope, the backlog size and only the chosen accounts.
- Cancelling makes nothing. Confirmed, one director and its workers start on the chosen accounts only.
- Closing and reopening the app keeps one director, with no duplicates.

**Covered by:** Covered. `test/ui/scenario-swarm-native-start.js`; `test/ui/scenario-swarm-account-start.js`; `daemon/tests/swarm_start.rs`.

### See a swarm's agents and status
**As the owner, I** see each swarm as a named folder in the agents list.
**Steps:**
1. Open the swarm in the agents list.
**Expected:**
- The swarm shows its name and job count. Inside are the director, the workers and the jobs, a page at a time.
- Capacity explains blocked or reduced work. A rename and a restart keep the folder.

**Covered by:** Covered. `test/ui/scenario-swarm-status.js`; `test/ui/scenario-swarm-hierarchy.js`; `test/ui/scenario-swarm-scale.js`. The swarms are planned through the daemon.

### Pause, resume, extend or stop a swarm
**As the owner, I** control a running swarm from its row.
**Steps:**
1. Right-click the swarm and choose Pause, Resume, Extend Swarm Deadline…, Turn Swarm Off or Stop Swarm….
**Expected:**
- Pause and Resume take effect within 2 seconds. Extend adds 30 minutes. Stop asks first, then cancels the queued work.

**Covered by:** Covered. `test/ui/scenario-swarm-status.js`; `daemon/tests/swarm_control.rs`.

### Change which accounts a running swarm may use
**As the owner, I** narrow or restore a running swarm's accounts and see what each has left.
**Steps:**
1. Choose Change Swarm Accounts… on the swarm and remove or restore an account. Look at Capacity.
**Expected:**
- Only the accounts I first chose are offered. Removing one stops new use but keeps running workers.
- Capacity names each account and says which usage is measured and which is a guess.

**Covered by:** Covered. `test/ui/scenario-swarm-native-start.js`; `test/ui/scenario-swarm-allowance.js`; `test/ui/scenario-swarm-worktrees.js`; `daemon/tests/swarm_account_selection.rs`.

---

## Phone remote

The phone app is Overseer Remote. In the test run, each phone screen is checked against a fake Mac, and the Mac is checked with a stand-in phone written for the tests. Nothing in the run joins the real phone app to a real Mac: `phone/integration` and `phone/e2e` do that, but nothing runs them. So almost every story here is Partly.

### Turn on phone access and pair a phone
**As the owner, I** pair my phone by scanning a code and approving it on the Mac.
**Steps:**
1. In Overseer's chat, open More options (…) → Phone Access… → Pair a Phone….
2. Scan the code in Overseer Remote and keep the phone's name.
3. On the Mac, click Pair.
**Expected:**
- The window shows a code that works once and expires after two minutes, with New code.
- Nothing pairs until I click Pair. Don't Pair pairs nothing.
- Then the phone is listed as connected, with Full control.

**Covered by:** Partly — the Mac's side is checked in the real app, with a stand-in phone. The phone app's pairing screen is checked only against a fake Mac. The test turns phone access on for the local network from the command palette; the owner's app uses Tailscale by default, and no test presses "Turn On and Pair". `test/ui/scenario-phone-access.js`; `test/ui/scenario-phone-tailnet-approval.js`; `daemon/tests/gateway.rs::ac117_pairing_needs_the_mac`; `phone/src/screens/__tests__/PairScreen.test.tsx`.

### Pair once: the phone reconnects by itself
**As the owner, I** pair my phone once and never pair it again.
**Steps:**
1. Close and reopen the phone app. Restart or update Overseer on the Mac. Turn phone access off and on.
**Expected:**
- The phone reconnects by itself, as the same device, with no code and no question.
- The Mac shows it as "last seen …" while away and "connected" when back.

**Covered by:** Partly — the daemon and the Mac's list are checked. The phone app's own reconnecting is checked only against a fake Mac. `daemon/tests/gateway.rs::ac141_a_phone_pairs_once`; `test/ui/scenario-phone-access.js`; `phone/core/test/client-pair-once.test.ts`.

### A phone on Tailscale waits for my OK
**As the owner, I** allow my phone's Tailscale address on the Mac before it can connect from outside my Wi-Fi.
**Steps:**
1. The phone tries to connect over Tailscale.
2. On the Mac, open Phone Access and choose "Allow 100.64.0.2". Then pair as usual.
**Expected:**
- Before I allow it, the phone is refused and the Mac shows one request with an Allow button.
- Allow adds exactly that address. Pairing still needs my Pair.
- The allowed address survives a restart.

**Covered by:** Partly — the address is faked and phone access is turned on through the daemon. What the phone shows while refused is not checked. A real Tailscale network is the owner's check. `test/ui/scenario-phone-tailnet-approval.js`; `daemon/tests/gateway.rs::ac116_peers_outside_the_local_network_are_refused`.

### See every agent on the phone
**As the owner, I** open the phone app and see all my agents the way the Mac lists them.
**Steps:**
1. Open the phone app and tap Agents. Use the filters or search.
**Expected:**
- Every agent, grouped by repository, with the ones that need me first.
- Each row names its account. Changes on the Mac show without a refresh.
- When the Mac can't be reached, the last list stays, marked with its age.

**Covered by:** Partly — the phone's list is compared with the Mac's and drawn against a fake Mac; no test opens it against a real daemon. The comparison is with the old VS Code side bar's code. `phone/model/test/agents-parity.test.ts`; `phone/src/screens/__tests__/AgentsScreen.test.tsx`; `daemon/tests/gateway.rs`.

### Read an agent's chat and review its changes on the phone
**As the owner, I** open an agent on the phone to read its conversation and look at its changes.
**Steps:**
1. Tap an agent. Read the conversation. Tap Changes, open a file, and accept or reject a change.
**Expected:**
- The conversation matches the Mac's, and new output arrives live.
- Changes lists the files. Accept and reject change the files on the Mac.

**Covered by:** Partly — the daemon's review answers to a phone are checked, and the screens only against a fake Mac. `daemon/tests/phone_methods.rs::ac126_review_on_the_phone`; `phone/model/test/conversation-parity.test.ts`; `phone/src/screens/__tests__/ConversationScreen.test.tsx`, `ChangesScreen.test.tsx`.

### Reply to an agent, answer it or stop it from the phone
**As the owner, I** send a message, answer a permission request or stop an agent from my phone, and it happens exactly once.
**Steps:**
1. Open an agent, type a message and send it.
2. Tap Allow or Deny on a request.
3. Tap Stop.
**Expected:**
- The message goes once, even if the connection drops or the phone retries.
- If the Mac answered first, the phone shows that answer. Only one answer reaches the agent.
- The agent's chat on the Mac shows "Stopped from <phone name>".

**Covered by:** Partly — "exactly once" is checked in the daemon and in the phone's connection code against a fake Mac. The Mac shows a phone's Stop. The phone's own screens are checked only against a fake Mac. `daemon/tests/gateway.rs::ac122_a_request_sent_again_acts_once`, `::ac125_two_surfaces_answering_one_request_give_one_answer`; `test/ui/scenario-phone-access.js`; `phone/core/test/client-exactly-once.test.ts`; `phone/src/screens/__tests__/ConversationComposer.test.tsx`.

### Start a new agent from the phone
**As the owner, I** start a new agent from my phone in one of my repositories.
**Steps:**
1. Agents → New agent. Pick the repository, the tool, the account and model, type the task and tap Start.
**Expected:**
- Only repositories Overseer knows are offered, with the account's own models.
- Start sends one request and opens the new agent. An account in a group that is off is refused with a reason.

**Covered by:** Partly — the daemon starts agents for a phone and refuses what it should. The form is checked only against a fake Mac. `daemon/tests/gateway.rs`; `daemon/tests/account_groups.rs::ac320_the_phone_switches_groups_through_the_daemon_and_sees_the_macs_switches`; `phone/src/screens/__tests__/NewAgentScreen.test.tsx`.

### Talk to Overseer from the phone
**As the owner, I** continue my conversation with Overseer from the phone.
**Steps:**
1. Open the phone app on Overseer. Send a message, answer a proposal, and change Overseer's permission mode.
**Expected:**
- It is the same conversation as on the Mac, and my message is recorded once, from the phone.
- A mode change on the phone shows on the Mac, and the other way round.

**Covered by:** Partly — the daemon side is checked with a stand-in phone. No test checks that the Mac's chat shows the phone's message; the phone screen is checked only against a fake Mac. `daemon/tests/phone_methods.rs::ac128_the_phone_continues_overseers_daemon_owned_conversation`; `phone/src/screens/__tests__/OverseerScreen.test.tsx`.

### Accounts and groups on the phone
**As the owner, I** see my accounts and usage on the phone, and switch accounts or groups on or off.
**Steps:**
1. Open Accounts on the phone. Switch a group off, then on. Sign in a Codex account with a code.
**Expected:**
- The same groups, accounts, plans and usage as the Mac. A switch on either side shows on the other.
- A Claude account says "Sign in on the Mac". No login ever reaches the phone.

**Covered by:** Partly — the daemon side is checked with a stand-in phone; the screen only against a fake Mac. `daemon/tests/phone_methods.rs::ac127_everything_else_overseer_has`; `daemon/tests/account_groups.rs`; `phone/src/screens/__tests__/AccountsScreen.test.tsx`.

### Make a phone watch-only, or remove it
**As the owner, I** limit a phone to watching, or remove it, from the Mac.
**Steps:**
1. Open Phone Access on the Mac. On the phone's row choose Watch only, Rename… or Revoke….
**Expected:**
- A watch-only phone still reads everything, but every change is refused, and it shows no buttons that change things.
- Revoke asks first, ends the phone's session at once, and its key never works again. The phone offers pairing again.

**Covered by:** Partly — the Mac side is checked in the real app with a stand-in phone. What the phone app shows is checked only against a fake Mac. `test/ui/scenario-phone-access.js` (section 7); `daemon/tests/gateway.rs::ac119_devices_scopes_and_revoking`; `phone/src/session/__tests__/session.test.ts`.

### Phone notifications when an agent needs me
**As the owner, I** get a phone notification when an agent needs me, and can tap Allow on it.
**Steps:**
1. Allow notifications on the phone. An agent asks for permission while I'm away from the Mac. Tap the notification or its Allow.
**Expected:**
- A notification within 5 seconds, such as "Claude · shop-api — Needs your permission", with no private text unless I turned it on.
- Tapping opens that agent. Allow unblocks it.
- None for an agent I'm looking at on the Mac.

**Covered by:** Partly — the daemon's sending is checked with notifications written to a folder instead of Apple's service. Real delivery and tapping need a device. `daemon/tests/phone_methods.rs::ac129_needs_you_notifications_you_can_switch`; `test/ui/scenario-phone-access.js`; `phone/src/notifications/__tests__/routing.test.tsx`.

### Merge, open a pull request or clean up from the phone
**As the owner, I** finish an agent's work from the phone.
**Steps:**
1. Open a finished agent → More → Merge back, Pull request or Clean up.
**Expected:**
- Merge back shows its plan first, then merges or cancels cleanly.
- Pull request pushes and opens the pull request with the Mac's GitHub sign-in.
- Clean up names files that would be lost and keeps them unless I confirm.

**Covered by:** Partly — the daemon side is checked with a stand-in phone; the screens only against a fake Mac. `daemon/tests/phone_methods.rs::ac127_everything_else_overseer_has`; `phone/src/screens/__tests__/MergeScreen.test.tsx`, `PullRequestScreen.test.tsx`.

### The phone app looks like Overseer
**As the owner, I** see the same Overseer mark and themes on the phone as on the Mac.
**Steps:**
1. Look at the app icon, the launch screen and the screens, in light and dark mode.
**Expected:**
- The icon, launch image and header use Overseer's own mark.
- Screens use Overseer Light or Overseer Dark and follow the phone's setting.

**Covered by:** Needs the owner/live. The rules are checked by `phone/scripts/__tests__/brand-marks.test.ts` and `phone/src/theme/__tests__/useTheme.test.tsx`; how it looks on a real phone is the owner's check.

---

## Settings and themes

### Overseer Dark and Overseer Light
**As the owner, I** switch between Overseer Dark and Overseer Light, and every view follows at once.
**Steps:**
1. Switch the theme from Overseer Dark to Overseer Light.
**Expected:**
- Open views change without a reload.
- Icons stay visible, and colours come only from the theme.

**Covered by:** Partly — the tests switch themes by writing the settings file, not with the theme picker. In Light, only the background change is checked. The theme check runs on the editor's default themes, not on Overseer Light. `test/ui/scenario-look.js`; `test/ui/scenario-theme.js`; `test/ui/scenario-storage-unavailable.js`.

### Tools shown by name and a plain icon
**As the owner, I** see Claude Code, Codex and the other tools by name with a plain icon, and no company logos.
**Steps:**
1. Look at agent rows, the composer's agent chip, grid tiles and Accounts.
**Expected:**
- Plain icons only. The app ships only GitHub's logo.

**Covered by:** Covered. `test/ui/scenario-look.js`.

### One Overseer mark everywhere
**As the owner, I** see the same Overseer mark everywhere.
**Steps:**
1. Look at the status bar, the composer's heading, notifications and the Dock.
**Expected:**
- Each uses the Overseer mark, and no other Overseer logo exists.

**Covered by:** Partly — no test checks Overseer.app's own Dock or Finder icon. `test/ui/scenario-brand.js`.

---

## Reliability

### Agents keep working when I quit the app
**As the owner, I** quit Overseer.app while agents work, and they carry on.
**Steps:**
1. Start an agent, quit the app, and reopen it.
**Expected:**
- The agent kept running, and its view and history come back.
- On quitting with agents running, Overseer sends one notification naming them and how to stop them.

**Covered by:** Partly — the notification on quitting is checked only in the daemon, with the window connections faked. `test/ui/scenario-restore.js` (the agent still runs after quit and reopen); `daemon/tests/protocol.rs::ac45_last_vscode_window_closing_with_active_runs_posts_a_notice_but_a_reload_does_not`. The LIVE `test/ui/scenario-background.js` still describes VS Code.

### Stop all agents and the daemon
**As the owner, I** choose Stop Agents and Daemon… to stop everything at once.
**Steps:**
1. Choose Stop Agents and Daemon… from the agents list's menu and confirm.
**Expected:**
- The confirmation says how many agents are running.
- After confirming, every agent stops, the daemon exits, and nothing is left running.

**Covered by:** Partly — no app test confirms the dialog and checks that agents stop; the app test reads the dialog and cancels. `test/ui/scenario-swarm-native-start.js`; `daemon/tests/protocol.rs::ac45_stop_all_interrupts_runs_forces_stragglers_and_exits_the_daemon`.

### After a daemon crash, running agents are picked up again
**As the owner, I** keep my agents if Overseer's background program crashes or restarts.
**Steps:**
1. With agents running, the daemon is killed and starts again.
**Expected:**
- The app briefly shows "disconnected", starts the daemon again and reconnects. Layout and drafts are kept.
- An agent still running is picked up again, never started twice. Output it wrote meanwhile is kept.
- An agent whose process died is shown as lost, and never restarted on its own.

**Covered by:** Partly — no test checks how a picked-up or lost agent looks in the app. `daemon/tests/protocol.rs::ac05_ac07_state_survives_daemon_crash_and_reattaches`, `::ac07_lost_session_is_reported_not_running`; `daemon/tests/shared_launch.rs`; `test/ui/scenario-main.js`; `test/ui/scenario-layout-persist.js`.

### A busy database shows a plain message
**As the owner, I** see a plain sentence when Overseer can't save its data for a moment, never database errors.
**Steps:**
1. While Overseer's database is busy, stop an agent whose chat is on screen and one whose chat is not.
**Expected:**
- The on-screen chat shows "Overseer could not read or save its own data just now. Try again in a moment."
- The other agent is named in the window's status line, with the same words.
- No "database is locked" text anywhere. The agent stops once the database is free.

**Covered by:** Covered. `test/ui/scenario-storage-unavailable.js` (a real lock on the test daemon's database).

---

## Updating Overseer

### Install a new build
**As the owner, I** run `scripts/deploy` to install a new build without breaking running agents.
**Steps:**
1. Run `scripts/deploy` while an agent is running.
**Expected:**
- It waits until no agent runs, then installs the new build and restarts the daemon once.
- With `--no-wait` and an agent running, it changes nothing and says why.
- Overseer.app is rebuilt and reopened.

**Covered by:** Partly — no test checks that Overseer.app is rebuilt and reopened. The automatic deploy after a merge (`test/deploy/self-restart.js`, `test/deploy/auto.js`) is not in the run. `test/deploy/run.js`; `daemon/tests/deploy_shutdown.rs`.

### Roll back to the previous build
**As the owner, I** run `scripts/deploy --rollback` when a build is bad.
**Steps:**
1. Run `scripts/deploy --rollback`, then `scripts/deploy --status`.
**Expected:**
- The previous build is installed and running.
- Agents, accounts and data are unchanged, and logins are untouched.
- `--status` shows what was rolled back.

**Covered by:** Covered. `test/deploy/run.js` ("--rollback brings A back; data and logins intact; --status shows it").

---

## Notes on the tests

Things found while reading the tests, worth a look:

- `test/ui/scenario-popout.js` skips itself in the standalone app and still reports a pass.
- `test/ui/scenario-main.js`, `test/ui/scenario-review.js` and `test/ui/scenario-follow.js` need the `opencode` program installed on the Mac. Without it the standalone build turns OpenCode off, and these tests can't do their OpenCode steps.
- `test/standalone/scenario-*.js` are real tests of the app, but `scripts/test-all` does not run them.
- `test/ui/scenario-theme.js` checks the editor's default themes and the bold Overseer theme, not Overseer Dark and Light.
- `test/ui/scenario-phone-access.js` turns phone access on from the status bar and command palette, while the owner uses the "…" menu. The phone list comparison (`phone/model/test/agents-parity.test.ts`) still compares with the old VS Code side bar's code.
- Several tests still describe VS Code but check the standalone app: `scenario-trust.js`, `scenario-scopes.js`, `scenario-audio.js`, `scenario-goals.js`, `scenario-center.js`. The LIVE `scenario-claude-live.js` and `scenario-codex-live.js` may no longer match how Codex runs.
- Some steps are driven by commands or code instead of the visible control (the list's Filter Agents…, Send back from an agent chat window, grid sort and filter). They are counted as covered except the list filter, where most choices are never applied.
