# RFC: Account groups (work and personal)

Status: accepted; criteria AC-308 to AC-326 in the main RFC. Builds on
[account governance](account-governance.md) (accounts, AC-46) and the account labels of AC-235.

## Problem

Someone may sign in to both work and personal accounts, for example one ChatGPT account for each. Nothing stops Overseer from using a work account for personal
work, or the other way round: a new task, Overseer's own turns, a failover or a continuation can
land on any signed-in account. The owner needs one switch that keeps a whole set of accounts out of
use, and to see on every task which account it started on.

## Model

| Concept | Meaning |
| --- | --- |
| Group | A named set of accounts. There is only **Personal** at first; the owner adds others (for example "Work", "Client A"). Every account, including local models and the Mac's default logins, is in exactly one group. |
| On / off | Each group is on or off. An account can be used only while its group is on. |
| Started on | The account and group a task started on, kept with the task for good. |

- **Stored on disk.** Groups, the account-to-group mapping, and on/off live in the daemon's store,
  on disk. They survive restarts of the app, the daemon and the Mac, and every surface reads the
  same values.
- **New accounts.** Adding an account asks for its group, with Personal preselected. Existing
  accounts start in Personal, and the owner moves them.
- **One rule, enforced in the daemon.** "This account can be used" is decided in one place in the
  daemon, so no surface (desktop, phone, TUI, Overseer's own turns, Swarm, Auto, watchers,
  failover) can get around it.

## Owner decisions (after the plan review)

- **One rule, one list (2026-12-08, replaces the per-task set below).** An agent may use every
  account that is on: its group on and the account on. There is no per-task allowed set, no default
  for new tasks and no question when a second group is made. The agent's account picker is the
  Accounts view's tree: its checkboxes are the global switches, and a click on an account switches
  that agent. Overseer's "Use:" still chooses where a task Overseer starts begins. Wherever this
  document says "allowed set", read "the accounts that are on".
- **Groups stay separate unless you ask (2026-12-08).** A move nobody asked for (Continuity after a
  usage limit, an account or group turned off, a local model taking over) stays in the group of the
  account the agent is on now; with nothing usable there the agent waits and says why. A move you
  ask for (a click in the picker, or telling Overseer to continue on an account) may go to any
  account that is on. Overseer may tell you about a usable account of another group, and uses it
  only when your own message asked. The group is read from the agent's current account, never
  stored per task. A frozen Auto or Swarm pool you reviewed is that task's own list.
- **Off is per group AND per account.** Each group and each account has its own on/off switch. An
  account can be used only when both it and its group are on. Nothing at all runs on an account
  that is off: no turns, and no background checks (usage, sign-in status, model lists); it shows
  "off".
- **Tasks you start** may use only the group of the account they started on, unless you tick more.
- **Three layers, one rule (later).**
  1. *Global switches:* each group and each account is on or off; off is a hard wall nothing passes.
  2. *Default for new tasks:* what the group dropdown starts with. Creating the second group asks
     once, in plain words: "Should your tasks use all available groups?" Yes: every group that is on
     starts checked. No: only the group a task starts in starts checked. It can be changed later in
     settings. Someone with one group never sees it.
  3. *Per-task override:* each task's account menu shows its allowed groups and accounts, filled from
     the default; the owner can tick more or fewer. Overseer's chat has the same pick as a dropdown with a
     checkbox for each group ("Use: ▾"), starting from that default, for the tasks Overseer starts.

  Every path that picks an account (new task, Continuity, failover, Auto, Swarm, Overseer) asks the
  same two things: is it on, and is it in this task's allowed set.
- **The Mac's default login is left alone:** it is an account like any other, in one group,
  following its switches. Overseer does nothing special when it changes identity or matches another
  listed account; choosing the account for a task already works.
- **Phone:** turns groups and accounts on and off, and moves accounts between groups, with a
  confirm when moving out of a group that is off, the same as the Mac.
- **Known limit:** an agent with terminal access could turn a group back on through the daemon.
- **Overseer** on a Personal account may read and steer Work tasks; a watcher uses an account from
  the watched task's group.
- **Local models** belong to a group like any account (Personal by default). Going local when
  offline needs no switch permission with Continuity on, but only to local models in a group that
  is on and allowed for the task. Accounts that need an API key for a hosted provider through
  OpenCode (for example Fireworks) are out of scope for now.
- **Your own choices:** "Continue on another account" and your Yes to an Overseer proposal count as
  your choice.
- **A usage limit tries the same agent first, then moves down the order**: with Continuity on,
  Overseer sends the task's next turn to another available account of the same agent inside the
  allowed set. When every allowed account of that agent is exhausted, it continues on the next agent
  in the order Codex, Claude Code, Antigravity, then local models, as a handoff in the same task and
  workspace. It never moves back up the order by itself. With nothing left, or Continuity off, the
  limit card shows and the task waits.
- **A sign-out mid-task moves the same way**: when Codex's app server
  or Claude Code reports in its typed fields that the task's account is signed out, Overseer sends
  the turn to the next signed-in account of the same agent inside the allowed set, with the same
  switch card and thread and no question. An account the task left signed out is not taken again for
  it. Only when no allowed signed-in account is left does the task stop with "Agent needs you to
  sign in" (AC-279).
- **The "Use:" setting** is live for Overseer's next actions and saved into each task when it
  starts. A group turned back on, or a new group, is unchecked until you check it.
- **Swarm:** its approved accounts, cut down to the allowed groups; a group going off mid-run pauses
  the Swarm with the reason.
- **Upgrade:** tasks Overseer started may switch inside Personal; your tasks keep their account.
- **State is remembered** across restarts; nothing turns off at startup.
- **A queued message that fails** with "Account disabled" stays visible to resend and is never sent
  by itself.
- **Layout (previews before final):**
  - hide the group word while only Personal exists;
  - "started on" in a tooltip and the switch line;
  - the group as a prefix on the existing account chip;
  - the Accounts tree shows only providers that have accounts in a group, plus one "Add account"
    row per group;
  - "Use:" is one chip in the existing chip row ("Use: Personal ▾");
  - the side bar gets an "Accounts" section header (only Hierarchy and Accounts have titles).
- **Live tests:** fresh sign-ins in an isolated dev copy (never copied logins), trivial prompts, at
  most 12 turns on gpt-5.6-luna low and Haiku at its lowest effort. Whether two Claude logins stay
  apart on one Mac is checked first.

### Owner answers evening

- **Phone:** full parity with the Mac for groups and accounts: switching groups and accounts on and
  off, moving accounts, the "Use:" dropdown, and each task's allowed groups and accounts.
- **Who can change what:**
  - Only the owner, from the Mac, the phone or the TUI, changes global switches, groups and account
    membership.
  - Overseer gets no tool for those, and the daemon refuses such changes from Overseer's own tools
    and from agents.
  - Enforcement happens where the account is handed to the harness: a launch on an account the task
    may not use never happens.
  - Known limit: an agent with full computer access can still reach anything on the Mac.
- **Overseer on one account may steer a task on another account**, including a Work task, as long as
  that task is allowed to use its account. If the task's account is off, the task itself fails with
  the "not allowed to use this account" error, and the owner enables the account or changes it.
- **Local models:** Continuity alone handles moves to and from local models.
- **The owner's Yes:** a switch the owner approves (for example "Continue on another account" on a
  usage-limit card in the chat) counts as the owner's choice; one Overseer makes on its own follows
  the rules below.
- **Across harnesses:** Overseer may move a task across harnesses (Codex to Claude), inside the
  allowed set.
- **"Use:"** is a setting of Overseer's: each later action uses it. It is copied into a task when the
  task starts, and only the owner changes a task's allowed set after that.
- **New groups and "Use:":** if every group is selected, a new group is selected too. If only some
  are, a new group starts unchecked.
- **Losing an account:** agents and Swarms switch by themselves to another allowed account that is
  on; nothing pauses. Only when no allowed account is on does the task fail with the "not allowed to
  use this account" error.
- **Overseer and your tasks**: there is no per-task "Overseer may switch
  accounts" and no "Let Overseer change my tasks' accounts". With Continuity on, Overseer may move
  any task inside its allowed set; with Continuity off it leaves it on its card. The task's allowed
  groups and accounts are its control. Overseer never changes global switches.
- **Groups are just labels:** they remember their last state; only "Personal" exists at first.
- **Labels:** hide the group word while only Personal exists, but there is always a visible way to
  add a group.
- **Agent view header (preview first):**
  - The Audit / Follow / Diffs / Chat tabs move down one row, and "Follow" is renamed "Code". It
    follows by default, with the follow icon toggling it.
  - The account line shows the account the task started on, plus an icon that opens a dropdown to
    pick the task's allowed groups and accounts. This replaces today's cluttered account text.
- **Side bar:** an "Accounts" header, with the accounts grouped by account group.
- **Side bar bugs to fix:**
  - a gray bar under the accounts list;
  - "Hierarchy" touching the window edge, which needs horizontal padding.

### Owner answer

- **The next account is Continuity's.** With Continuity on, a task that loses its account, or
  reaches its usage limit, goes on by the path Continuity already takes to its next account, inside
  the task's allowed set ("if continuity is on it just uses the same path continuity does to get the
  next account"). There is no separate picker.
  - Continuity's own permission rule applies unchanged: it never loosens how a task asks by itself.
    A Claude Code task that asks first is not moved to Codex, which would run without asking. The
    chat says which account was lost, which account the task could go on to and what would change,
    with a Continue button that takes Continuity's own move after a yes. In Plan mode Codex runs
    read only, so the task moves.
  - A Claude Code usage limit (it says when it resets) goes Continuity's way when Continuity would
    move the task by itself. Otherwise the limit card stays, with its retry and continue offers.
- **Continuity off:** as before. A lost account still moves inside the allowed set when the move
  keeps how the task asks; a usage limit waits (Codex) or stays on its card (Claude Code). The
  refusal says why in the task: which account was lost, and either the account it could go on to
  and what would change, or that no other account it may use is on.

### Owner answer (later): one permission mode

- **The mode is Overseer's, the same on every harness** (AC-328): every harness runs in the mode
  Overseer is set to (Auto, Accept edits or Ask first). Auto is the default, and the mode is a select
  in Overseer chat. So a move to
  another account, Codex to Claude Code or back, keeps the task's mode exactly and goes by itself.
  This replaces the offer above: no move is held back for loosening how a task asks, and no
  Continue button is shown, since nothing loosens. A harness that cannot run in the task's mode is
  not a target (Codex's command line cannot ask, so a task that asks first goes to Codex's app
  server).
- With nothing else it may use on, the refusal says so, as before.

## Who uses which account

Agents and Overseer use accounts differently, so the rules differ.

**An agent keeps the account it started on.** A task's agent runs on the account chosen when it
started. Overseer never changes it quietly. Only these change it:
- **The owner,** by picking another account in the task's harness and account picker. That picker
  offers only accounts whose groups are on, and the next turn runs on the new account.
- **Overseer, with Continuity on** (this replaces the earlier per-task "Overseer
  may switch accounts"). Overseer may move any task to another account when the current one fails:
  on a usage limit, to another account of the same agent; when its account or group is turned off,
  inside the allowed set.
  This covers failover, Auto and Continuity. It moves only to accounts in the groups that task is
  allowed (below), and every switch is recorded in the chat ("Continued on Personal · ChatGPT B:
  ChatGPT A hit its limit").

**Overseer picks from the groups you check for it.** Under Overseer's composer is a row of group
checkboxes ("Use: ☑ Personal ☐ Work"). When a message is sent, the groups checked then are that
message's allowed groups. Overseer's own reply, and every agent, Swarm worker or switch it starts
because of that message, may use only accounts in those groups. Each task Overseer starts keeps
those allowed groups for good. The checkboxes keep their last state (saved on disk) and can change
before any message. A group that is off globally is shown unchecked and can't be checked.

**Overseer's own model** runs on the account the owner chose for Overseer. Its reply may move to
another account only through the toggles that already exist under its composer: Continuity (offline,
or a provider down, AC-197) or Auto routing, and only while that toggle is on. Even then it moves only
to accounts in the groups checked for that message whose groups are on, and the conversation says
which account answered. With those toggles off, or no allowed account available, the message fails with
"Overseer's account (Work · ChatGPT A) is turned off" (or unavailable) and a link to Overseer's
account setting.

## What off means

- **Global switch wins.** A group that is off can't be used by anything: no new task, turn,
  Overseer reply, watcher, Swarm or Auto worker, retry, failover or switch may start on its
  accounts. Pickers show those accounts dimmed with "Work is off".
- **A running turn finishes, then the task fails.** Turning a group off lets a turn already
  running on one of its accounts finish, so no work is lost. The task's next turn, including any
  queued message, fails with "Account disabled: Work is off". If the task allows Overseer to
  switch accounts and one of its allowed groups has an account that can take over, Overseer
  switches instead and says so. Otherwise the task stays failed until the owner turns the group
  back on or picks another account. Nothing restarts by itself.
- **Nothing left.** If every account a harness accepts is off, New Task says so and links to the
  group switches, instead of failing at launch.

## Where you see it

- **Accounts view.** Groups are the top level. Today's tree (provider, then its accounts) sits
  indented inside each group:

  ```
  ▾ Personal                          [on]
     ▾ ChatGPT
          Mac's default login   Pro · you…@example.com
          ChatGPT B             Prolite · you…@example.com
     ▾ Claude
          Mac's default login   Pro · you…@example.com
     ▾ OpenCode
          Local models          no account needed
  ▾ Work                              [off]
     ▾ ChatGPT
          ChatGPT A             Team · you…@work.example
  + Add group
  ```

  Every provider is listed under every group, even with no accounts there yet, each with its own
  add button, so an account is added straight into the group it belongs to. Each group row has its
  switch, a rename, and a delete (only when empty). Accounts move between groups by drag or by a "Move to group" menu.
- **Quick toggle.** The status bar or menu bar shows which groups are on ("Personal · Work off").
  One click toggles a group without opening the window.
- **Task label.** Every task shows the account it runs on as "*Group* · *Account*" (for example
  "Work · ChatGPT A") in the agents list, the chat header and the phone. After a switch, the label
  shows the new account and the chat keeps the line recording the switch.

- **Phone parity.** Overseer Remote gets the same: its Accounts screen is grouped the same way
  (groups, then every provider, then accounts), each group can be switched on and off from the
  phone, and its pickers dim accounts whose group is off. A switch on either side shows on the
  other at once, because both read the daemon's store.

## Out of scope (for now)

- Per-repository or per-folder rules (for example "this repo is work only").
- Time-based schedules (for example "Work on 9–6").
- Moving an existing task's history between accounts.

## Acceptance

[AC-308 to AC-326](../overseer-rfc.md#account-groups--owner-request) in the main RFC.
