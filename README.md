# Overseer

Overseer is a Mac app for running and overseeing coding agents (Claude Code, Codex, OpenCode and Antigravity) on
your own accounts. A background program, the daemon `overseerd`, runs each agent in its own Git
worktree, so agents keep working when the app is closed. The Mac app, a terminal app
(`overseer-tui`) and a phone app (Overseer Remote) all show and control the same agents. The Mac
app is built on VSCodium, the open-source build of the VS Code editor.

Contents: [Quick start](#quick-start) · [Daily use](#daily-use) · [Development](#development) ·
[Status](#status) · [Project documents](#project-documents)

## Quick start

You need macOS on Apple silicon, Rust with `cargo`, Node 24, Git, the Xcode command-line tools
(for the bundled notifier app) and [just](https://github.com/casey/just) (for `just dev`). Install
and sign in to the agent programs you want to use (Claude Code, Codex, OpenCode, Antigravity). Download the
VSCodium archive named in [`standalone/base.json`](standalone/base.json) once; the build checks its
SHA-256.

Build the daemon and the app's Overseer code, then install the app:

```bash
git clone https://github.com/beelol/overseer.git && cd overseer
npm ci --prefix extension/branch-diff/tooling/review --ignore-scripts
npm ci --prefix extension/tooling/vsce --ignore-scripts
node extension/scripts/package.js
node scripts/standalone install --archive /absolute/path/VSCodium-darwin-arm64-1.143.17183.zip \
  --vsix "$PWD/extension/overseer-0.1.0.vsix"
```

`package.js` builds `overseerd` in release mode and packs it with the app's Overseer code into a
VSIX (the package the app loads). `scripts/standalone install` builds `~/Applications/Overseer.app`
from it. Open the app, add an account and start an agent. The app starts the daemon when it needs
it, and quitting the app leaves the daemon and its agents running.

To update an installed Overseer from `main`, run `scripts/deploy`. It builds `origin/main` in its
own clone, waits until no agents are running, installs the daemon under
`~/Library/Application Support/Overseer/bin` and rebuilds the app. `scripts/deploy --status` shows
what is installed and `scripts/deploy --rollback` returns to the previous deploy.

The terminal app reads the same daemon:

```bash
cargo build --release -p overseer-tui
target/release/overseer-tui
```

Press `?` in it for every key. Its design is in [the TUI RFC](docs/rfcs/tui.md).

## Daily use

The main window has the agents list and your accounts on the left, the Agent view and the Agent
grid in the middle, and Overseer chat on the right.

- **Overseer chat** (⌥⌘O) is a conversation with Overseer itself, an agent that starts, watches and
  answers your other agents for you. It stays put whichever agent you look at.
- **New Agent** (⌥⌘N) starts an agent: pick the repository, the agent program, the account, a new
  worktree or your current checkout, and the prompt.
- **The Agent view** shows one agent in four tabs. **Audit** lists every turn and action with its
  result. **Code** opens the files the agent edits as it edits them, and pauses when you scroll.
  **Diffs** is an editable review of the agent's changes, where you accept or reject each change.
  **Chat** is a direct conversation with that agent, including its permission requests.
- **The Agent grid** (⌥⌘G) shows up to nine live Agent views per page, with sort, filters and pages.
  Each tile has its own tabs.
- **Accounts and groups.** Each account is a sign-in to a provider (ChatGPT, Claude, or local models
  through OpenCode); Overseer uses the agent program's own login and never asks for API keys. A group
  is a named set of accounts, such as Personal or Work. Turning a group off keeps its accounts out
  of use everywhere, and each agent records the account it started on.
- **Continuity** keeps a task going when an account reaches its limit or the network drops: the task
  continues on the next allowed account, then on a local model (Ollama or MLX) chosen to fit the
  Mac's free memory and disk.
- **Mods** are add-ons that change how agents work, such as extra instructions, tools or skills.
  Open **Overseer: Mods** from the command palette to add one and choose where it applies: all
  agents, one repository or one agent. The bundled mods are listed in [docs/mods.md](docs/mods.md).
- **The phone.** Connect the Mac and the iPhone to the same Tailscale network (a private network
  between your devices). In Overseer chat, open **More options (…)** beside the send button, choose
  **Phone Access → Pair a Phone**, scan the code in Overseer Remote and approve the phone on the Mac.
  A paired phone reconnects on its own; a **Watch only** phone can read but not change anything. The
  Mac must be awake. The phone app's source is in [`phone/`](phone).
- **Find File** (⌘T) opens a file by its name or part of its path. In an agent's Code or Diffs it
  searches that agent's worktree; anywhere else it searches every agent's.
- **Jump To** (⌥⌘M, or Jump To in the app menu) lists each Overseer window (the agents list,
  Overseer chat, the Agent view, the agent's chat and the grid) and brings the one you pick forward.
- **Finishing an agent's work.** **Merge Back…** commits the worktree, shows exactly what will land
  and merges only after you confirm. **Open PR…** pushes the branch and opens a GitHub pull request
  instead.

Overseer keeps its data in `~/Library/Application Support/Overseer`. If the daemon restarts, it
reattaches to running agents or marks them as lost; it never relaunches work on its own. Worktrees
are removed only when you choose **Clean Up Worktree…**.

## Development

Rules for agents working on this repository are in [AGENTS.md](AGENTS.md).

**No backward compatibility yet.** Overseer has not had a stable release, so old formats, old install paths and migrations are deleted rather than kept.

### Try the Pi harness

Pi is an experimental macOS daemon option for individual tasks on an installed Ollama
model with tool support. Install Pi 1.11.0 through your own package manager and put its
Node runtime on the daemon's PATH. Set `OVERSEER_ENABLE_PI=1` and `OVERSEER_PI_PATH` to
the absolute path of that `pi` executable in the daemon's environment. Use
`overseerd ctl harness.list` to check that the daemon reports Pi as installed.

In New Agent, choose **Pi · Local**, select an installed Ollama model, then choose
**Ask before each edit** or **Read only**. This option appears only when the daemon
detects the supported Pi version. It does not replace the default agent.

From a client, create a task with `harness: "pi"` and `model: "ollama/<installed-tag>"`. Choose
`permission_mode: "plan"` for workspace reads only, or `"manual"` to approve each workspace
file edit. Follow-ups use the task's private Pi session. The route uses IPv4 loopback
Ollama without a provider login. Shell tools, Auto, Swarm, and automatic Continuity
handoffs are outside the Pi route.

### How Overseer runs

- **Production is the only unpaired process.** The production daemon runs on its own. Quitting
  Overseer.app never stops it, and nothing but production uses it.
- **`just dev` in any checkout or worktree** opens that checkout's own copy of the app, Overseer Dev,
  paired with its own dev daemon. The two start together and close together: quitting the app stops
  its daemon. It is a plain recipe with no flags.
- **As many as you like.** Each checkout gets its own Overseer Dev beside the others. Running
  `just dev` again in the same checkout restarts its daemon on the latest code and brings its window
  forward instead of opening a second one.
- **Each one is isolated.** It has its own daemon, data, socket, ports, app copy, profile, settings
  and login vault under `~/.overseer-dev/NAME`, and shares nothing with production or with other
  dev instances. Add accounts inside it when it needs them. `scripts/dev clean --name NAME` removes
  all of it. (The live worktree's `dev-live` keeps Overseer Dev's original profile.)
- **Always marked "!".** Every dev instance shows "!" and its checkout's name in the menu bar, window
  title, status bar and Dock (for example "Overseer Dev ! account-groups"), so it is never mistaken
  for production. Its notifications and links open its own app, never another checkout's.
- **Test builds are invisible.** UI tests run in hidden copies named "Overseer Test"
  (`scripts/standalone build … --test-host`): no Dock icon, not in ⌘-Tab, and windows that are
  transparent, click-through and left out of Mission Control.
- **Overseer Dev is unstable by design.** It reloads on every change in its checkout. If you work
  in it or on it, take care not to break the app you are running in.

The first time, build the base Overseer Dev app that every checkout's copy is made from with
`just dev-rebuild`. It reads the VSCodium archive and a VSIX from `~/.cache/overseer-closeout/inputs`
and runs the extension from the live worktree, `.claude/worktrees/live`. Extension changes reload on
their own; rebuild only after native or startup changes.

A dev daemon without the app, for scripts and the TUI:

```bash
scripts/dev up --name NAME --repo /path/to/worktree --vault   # build and start dev-NAME
scripts/dev ctl --name NAME state                            # call any daemon method
scripts/dev tui --name NAME                                  # the TUI on dev-NAME
scripts/dev logs --name NAME
scripts/dev clean --name NAME                                # stop it and remove its folder
```

`scripts/dev --help` lists every command. Never test against production. The design is in
[dev instances](docs/rfcs/dev-instance.md).

### Tests

In a fresh checkout or worktree, run `scripts/fetch-test-pnpm` once before `cargo test`: the mods
and harness-pin tests read Overseer's pinned pnpm release from `target/test-fixtures`, and the
script puts it there after checking its pinned SHA-256. `scripts/test-all` runs it for you.

| Command | What it runs |
| --- | --- |
| `scripts/test-all` | Everything, with one summary: Rust, unit tests, the source check, the link check, the phone's tests, dev and deploy tests, and every UI scenario. `--no-ui` skips the UI scenarios, `--only=a,b` picks some, `--jobs=N` sets how many run at once, `--live` adds the scenarios that spend paid turns. |
| `cargo test --workspace` | The daemon, the TUI and the shared Rust code. |
| `node test/unit/run.js` | Every unit test of the app's Overseer code; `node test/unit/NAME.js` runs one. |
| `npm run check --prefix extension` | A syntax check of the app's Overseer code. |
| `scripts/check-links` | Every relative link in this README. |

To run one UI scenario by hand, build a hidden test app with
`scripts/standalone build --root /absolute/standalone-test --archive … --vsix … --connection isolated --test-host`,
then run:

```bash
HOME=/var/empty OVERSEER_TEST_PRIVATE_RUNTIME=1 OVERSEER_UI_REQUIRE_HIDDEN=1 \
  OVERSEER_STANDALONE_TEST_BUILD=/absolute/standalone-test node test/ui/scenario-NAME.js
```

### Keeping the Mac usable

Several agents often build and test on the same Mac, so keep the load low:

- Prefix builds and tests with `nice -n 20`.
- `scripts/test-all` takes a machine-wide lock: one full run at a time, and the next one waits.
- A number in `$TMPDIR/overseer-test-jobs-max` caps how many UI scenarios any run opens at once.
  Outside a full run, run at most one UI scenario at a time, and none while a full run holds the lock.
- Leave nothing running: stop test windows, dev daemons and simulators, and run
  `scripts/dev clean --name NAME` when you are done.

### Generated files

After changing `protocol/protocol.json`, run `python3 protocol/capabilities.py` to update the phone
method table below (`--check` only checks that it is current).

### Suggested dev improvements

Not urgent; picked up when there is time.

- A dev copy (`scripts/dev up`, `just dev`) runs Claude Code and the other harnesses from the
  installed Overseer's harness folder (`~/Library/Application Support/Overseer/harnesses`). It only
  reads them, but a dev copy should use its own copy, or a shared download cache that isn't the
  installed app's, so that it depends on nothing outside its own folder.
- Logins made inside a dev copy outlive it. Claude Code keeps each account's login in the macOS
  Keychain (an entry named `Claude Code-credentials-<hash of the account's config folder>`), so
  `scripts/dev clean` removes the dev folder but not those entries; for now they are deleted by hand
  in Keychain Access. Better: give each dev copy its own credential vault (a separate keychain file,
  or file-based logins where a tool supports them) that is deleted with the dev folder, so a dev copy
  is as easy to throw away as a container.

## Status

Overseer works on macOS on Apple silicon and is under active development. Windows, Linux and phone
access away from your own network (other than over Tailscale) are not supported yet. Each feature's
design and acceptance criteria are in the [main RFC](docs/overseer-rfc.md).

### What a phone can do

<!-- phone-capabilities:start -->
364 methods: 107 available on a phone, 209 on the Mac only, 48 not yet. A *watch only* phone reads and cannot change anything. Generated by `python3 protocol/capabilities.py` from `protocol/protocol.json`.

| Method | What it does | On a phone | Who |
| --- | --- | --- | --- |
| `account.create` | Add an account, or add this computer's own sign-in back after it was removed | Available | Full control |
| `account.list` | Accounts with sign-in state and plan | Available | Every phone |
| `account.move` | Move an account to another group (a move out of a group that is off is confirmed first) | Available | Full control |
| `account.remove` | Remove an account and everything Overseer stored about it; this computer's own sign-in is not touched | Available | Full control |
| `account.set_enabled` | Turn one account on or off | Available | Full control |
| `account.usage` | Usage and limits of one account | Available | Every phone |
| `account_group.list` | Account groups, their accounts, and which are on | Available | Every phone |
| `account_group.overseer_use` | The groups and single accounts checked under Overseer's composer | Available | Every phone |
| `account_group.overseer_use.set` | Check or uncheck the groups and single accounts Overseer may use ("Use") | Available | Full control |
| `account_group.set_enabled` | Turn an account group on or off | Available | Full control |
| `antigravity.catalog` | What an Antigravity account offers (models, thought levels, plan), as agy last answered; null until it has answered once | Available | Every phone |
| `audio.get` | Audio Mode: on or off, its built-in voice (the Overseer pack or System voice) and the cues | Available | Every phone |
| `audio.voice_pack.list` | The one voice Audio Mode speaks with (the built-in Overseer pack or a local pack) and the local packs added; never a folder path | Available | Every phone |
| `audio.voices` | The Mac's installed voices for System voice | Available | Every phone |
| `auto.models.list` | An account's own model list, each model with its efforts (Codex: the list it last reported; Claude Code: its documented aliases) | Available | Every phone |
| `comparison.options` | The comparisons a run offers | Available | Every phone |
| `conflict.resolve` | Resolve a conflict between agents | Available | Full control |
| `connection.check` | Check the connection now | Available | Full control |
| `connection.status` | Online or offline, and whether Continuity is on | Available | Every phone |
| `continuity.handoffs` | Agents moved to another provider or to local, and back | Available | Every phone |
| `continuity.status` | Continuity's state: connection, local model, waits and handoffs | Available | Every phone |
| `continuity.waits` | Agents waiting for a provider to come back | Available | Every phone |
| `daemon.clients` | How many watching UIs are connected | Available | Every phone |
| `daemon.last_notice` | The last background notice | Available | Every phone |
| `device.notifications` | Read or change this device's notification switches and push token | Available | Every phone |
| `events.list` | A page of events | Available | Every phone |
| `events.subscribe` | Replay events after a cursor, then stream live events | Available | Every phone |
| `goal.answer` | Answer one current owner goal check for an agent or Overseer global goal | Available | Full control |
| `goal.clear` | Clear an agent goal or Overseer global goal without replaying queued work | Available | Full control |
| `goal.get` | Read an agent goal or Overseer global goal and its durable evidence | Available | Every phone |
| `goal.need.answer` | Resume one exact owner sign-in or owner-provided dependency need after the owner action on the Mac | Available | Full control |
| `goal.set` | Set an agent goal with explicit owner checking or additional harness command turns | Available | Full control |
| `harness.list` | Installed harnesses with versions and capabilities | Available | Every phone |
| `harness.pins` | The pinned agent tool versions and whether each is installed in Overseer's folder | Available | Every phone |
| `hello` | Say who is connecting; returns protocol, version and, for a device, its scope | Available | Every phone |
| `local.catalogue` | The local models Continuity may use | Available | Every phone |
| `local.downloads` | Local model downloads in progress | Available | Every phone |
| `local.inventory` | What is installed locally: Ollama, OpenCode, models | Available | Every phone |
| `local.models` | Local models and whether each fits this Mac's memory | Available | Every phone |
| `mlx.inventory` | MLX models installed in Overseer's private model folder | Available | Every phone |
| `mlx.status` | Whether the Apple Silicon MLX-LM runtime is installed and running | Available | Every phone |
| `mods.compare.get` | Read one local Compare Mods experiment | Available | Every phone |
| `mods.compare.list` | List local Compare Mods experiments | Available | Every phone |
| `mods.hooks` | List a run's Mods v2 hook calls in order, with what each did or why a step sat out | Available | Every phone |
| `mods.list` | Inspect optional text Mods | Available | Every phone |
| `mods.why` | Explain a run's desired and applied Mods | Available | Every phone |
| `ollama.status` | Whether Ollama is installed and running | Available | Every phone |
| `overseer.answer` | Answer one of Overseer's proposals | Available | Full control |
| `overseer.cancel` | Cancel one of Overseer's proposals | Available | Full control |
| `overseer.card` | One of Overseer's cards | Available | Every phone |
| `overseer.messages` | The conversation with Overseer | Available | Every phone |
| `overseer.send` | Say something to Overseer | Available | Full control |
| `overseer.session` | Overseer's session | Available | Every phone |
| `permission.run_mode` | An agent's permission mode in the owner's words, null for one that has none (a program) | Available | Every phone |
| `permission.task_mode` | Overseer's one permission mode (Auto, Accept edits, Ask first): the mode tasks start in when none is named, the select in the Overseer chat and New agent on the Mac and the phone. With `mode`, sets it; every surface hears the task_mode event | Available | Full control |
| `ping` | Keep the session alive; returns the daemon's time | Available | Every phone |
| `profile.create` | Add an account profile | Available | Full control |
| `profile.device_login` | Sign in with the provider's device code, in the phone's browser | Available | Full control |
| `profile.list` | Account profiles | Available | Every phone |
| `profile.logout` | Sign an account profile out | Available | Full control |
| `profile.rename` | Rename an account profile | Available | Full control |
| `profile.status` | Sign-in state of one account profile | Available | Every phone |
| `repo.added` | The repositories added to Overseer's projects that are still there | Available | Every phone |
| `repo.files` | Files of a worktree or repository, for mentions | Available | Every phone |
| `repo.inspect` | Branches, head and status of a repository Overseer knows | Available | Every phone |
| `repo.known` | The repositories Overseer has used | Available | Every phone |
| `review.accept` | Mark a hunk reviewed | Available | Full control |
| `review.marks` | The hunks marked reviewed for a run | Available | Every phone |
| `review.reject` | Revert a hunk in the worktree | Available | Full control |
| `review.unaccept` | Remove a hunk's reviewed mark | Available | Full control |
| `run.accounts.allow` | Tick or untick an account, or a whole group, for one agent (the accounts it may use); the last one it can use stays | Available | Full control |
| `run.active` | Runs that are active now | Available | Every phone |
| `run.follow_up` | Send a message to an agent | Available | Full control |
| `run.handoff` | Move an agent to local or another provider | Available | Full control |
| `run.interrupt` | Stop an agent's turn | Available | Full control |
| `run.limit_action` | Act on an agent’s usage limit from its chat: retry now or when it resets, cancel that, continue on another account (allowing it for the agent), or allow another group | Available | Full control |
| `run.permission` | Allow or deny a permission request | Available | Full control |
| `run.raw_output` | The end of a run's raw output | Available | Every phone |
| `run.request.answer` | Answer one exact stored native request with a generation-bound typed receipt | Available | Full control |
| `run.requests` | Ordered safe native pending requests and their durable collection cursor | Available | Every phone |
| `run.retry_now` | Retry a waiting agent now | Available | Full control |
| `run.targets` | Where an agent can be moved to (local, back, a provider) | Available | Every phone |
| `run.turns` | The turns of a run | Available | Every phone |
| `runs.stop_all` | Stop every active agent; the daemon keeps running | Available | Full control |
| `search` | Search tasks and runs | Available | Every phone |
| `state` | Every task, run, workspace and account profile | Available | Every phone |
| `task.archive` | Archive or restore a task | Available | Full control |
| `task.create` | Start an agent | Available | Full control |
| `workspace.changes` | Changed files of a workspace since the task started | Available | Every phone |
| `workspace.cleanup` | Remove a finished agent's worktree | Available | Full control |
| `workspace.cleanup_plan` | What cleaning up a worktree would remove | Available | Every phone |
| `workspace.diff` | The diff of a workspace against a comparison | Available | Every phone |
| `workspace.file` | One file of a workspace, at a comparison and in the working copy | Available | Every phone |
| `workspace.hunks` | The changes of one file as hunks, with their keys and reviewed marks | Available | Every phone |
| `workspace.merge_abort` | Abort merging back | Available | Full control |
| `workspace.merge_complete` | Complete merging back | Available | Full control |
| `workspace.merge_message` | The proposed commit message for merging back | Available | Every phone |
| `workspace.merge_message_ask` | Ask the agent to write the commit message | Available | Full control |
| `workspace.merge_plan` | What merging back would do | Available | Every phone |
| `workspace.merge_prepare` | Prepare merging back | Available | Full control |
| `workspace.merge_resolved` | Say conflicts are resolved | Available | Full control |
| `workspace.pr_open` | Open the pull request with the Mac's Git and GitHub credentials | Available | Full control |
| `workspace.pr_opened` | Record a pull request that was opened | Available | Full control |
| `workspace.pr_plan` | What opening a pull request would do | Available | Every phone |
| `workspace.pr_prepare` | Commit and prepare the branch for a pull request | Available | Full control |
| `workspace.status` | Git status of a workspace | Available | Every phone |
| `workspace.tree` | One directory of a worktree | Available | Every phone |
| `agent.area` | Set or read the area an agent works in | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `agent.briefings` | The briefings an agent was given | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `agent.cadence` | Set how often an agent checks in | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `agent.channel` | Turn briefings and the channel on or off | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `agent.check_ins` | An agent's check-ins | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `agent.digest` | A digest of what an agent did | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `agent.guardrail` | Add a guardrail to an agent | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `agent.guardrail_remove` | Remove a guardrail | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `agent.guardrails` | An agent's guardrails | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `agent.hold` | Hold an agent | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `agent.holds` | The agents on hold | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `agent.redirect` | Redirect an agent | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `agent.release` | Release a held agent | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `agent.share_deny` | Refuse shares to an agent | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `agents.roster` | Every agent, as Overseer sees them | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `channel.messages` | The agents' channel | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `conflict.dismiss` | Dismiss a conflict between agents | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `conflicts.list` | Conflicts between agents | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `overseer.answer_question` | Answer an agent's own question relayed in the Overseer chat | Not yet: the phone answers an agent's question on its own question card (run.request.answer) | — |
| `overseer.auto_repos` | Choose the repositories where Overseer may suggest Auto | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `overseer.cap` | Set Overseer's spending cap | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `overseer.chat_tools` | Choose whether Overseer's chat is Unrestricted or Limited | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `overseer.fresh` | Start a fresh Overseer conversation | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `overseer.level` | Set how much Overseer does on its own | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `overseer.propose` | Propose actions for the owner to approve | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `overseer.rally` | Rally the agents | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `overseer.retry` | Send a message Overseer could not answer once more | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `overseer.scan` | Scan an agent for conflicts | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `overseer.visit` | Open Talk to Overseer: what happened while you were away leads | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `run.clear_queue` | Clear an agent’s queue | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `run.fork` | Fork an agent from just before one of your messages (or after its last turn): a new agent in a new worktree, the original untouched | Not yet: rewind and Fork (standalone audit G4) came after the phone's first milestone; they are in the agent's chat on the Mac, where its files and the confirmation are | — |
| `run.mode` | An agent's permission mode (Ask first, Accept edits, Auto), set from its chat at once | Not yet: setting the mode from the agent's chat is set on the Mac; on the phone, Talk to Overseer sets it | — |
| `run.queue` | Queue a message for an agent | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `run.queued` | An agent's queued messages | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `run.redirect` | Redirect an agent | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `run.release` | End the idle command an agent waits on (an editor, a pager, a prompt), so it goes on | Not yet: it came with AC-337 after the phone's first milestone; on the phone, say "stop what it waits on" in Talk to Overseer | — |
| `run.resume_queue` | Send an agent’s paused queue | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `run.retry_turn` | Send an agent's failed last turn once more | Not yet: retry on a failed turn came with the standalone app's chats; the phone already has Retry now for waiting agents | — |
| `run.rewind` | Rewind an agent to just before one of your messages (or its last step): stop it, put its files back, continue its conversation from there | Not yet: rewind and Fork (standalone audit G4) came after the phone's first milestone; they are in the agent's chat on the Mac, where its files and the confirmation are | — |
| `run.rewind_plan` | What rewinding an agent to one of your messages would do: the files that change and how its conversation continues | Not yet: rewind and Fork (standalone audit G4) came after the phone's first milestone; they are in the agent's chat on the Mac, where its files and the confirmation are | — |
| `run.steer` | Send a message into an agent's running turn without stopping it, where its harness allows; else queue it, saying why | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `run.unqueue` | Remove a queued message | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `share.list` | What agents shared | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `share.withdraw` | Withdraw a share | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `watch.end` | End a watch | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `watch.findings` | What a watch found | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `watch.list` | The watches | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `watch.start` | Start a watch on an agent | Not yet: overseer itself (Gate S) came after the phone's first milestone; Talk to Overseer on the phone (AC-128) opens what it needs | — |
| `account_group.add` | Add an account group | The Mac only: groups are added, renamed, deleted and filled on the Mac; the phone switches them on and off | — |
| `account_group.delete` | Delete an empty account group | The Mac only: groups are added, renamed, deleted and filled on the Mac; the phone switches them on and off | — |
| `account_group.rename` | Rename an account group | The Mac only: groups are added, renamed, deleted and filled on the Mac; the phone switches them on and off | — |
| `agents.limit.get` | The app's agent limit and who is running | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `agents.limit.set` | Change the app's agent limit | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `audio.classify` | Classify an Audio Mode transition on the Mac | The Mac only: it is an internal Mac playback decision | — |
| `audio.pack.inspect` | Inspect a private Audio Mode pack folder | The Mac only: it names and reads a folder on the Mac | — |
| `audio.pack.preview` | Preview a line from the active Audio Mode pack | The Mac only: audio Mode plays on the Mac | — |
| `audio.pack.select` | Choose the Audio Mode pack used on the Mac | The Mac only: it changes a Mac playback setting and may name a private folder | — |
| `audio.pack.state` | Read the Mac's active Audio Mode pack and availability | The Mac only: it may describe a private folder on the Mac | — |
| `audio.preview` | Play a cue on the Mac | The Mac only: audio Mode plays on the Mac; it is set there | — |
| `audio.set` | Change Audio Mode | The Mac only: audio Mode plays on the Mac; it is set there | — |
| `audio.voice_pack.add` | Add a local voice pack from a Mac folder, read in place; never selects it | The Mac only: voice packs play on the Mac and name a private folder; a phone sees only each pack's label and availability | — |
| `audio.voice_pack.preview` | Play one of a voice pack's twelve lines on the Mac | The Mac only: voice packs play on the Mac and name a private folder; a phone sees only each pack's label and availability | — |
| `audio.voice_pack.remove` | Forget a local voice pack; its folder is left as it was | The Mac only: voice packs play on the Mac and name a private folder; a phone sees only each pack's label and availability | — |
| `audio.voice_pack.select` | Choose the one voice pack Audio Mode speaks with: builtin (Overseer) or a local pack | The Mac only: voice packs play on the Mac and name a private folder; a phone sees only each pack's label and availability | — |
| `auto.bridge.result` | An Auto child's result for its parent (run-bound bridge) | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `auto.bridge.review` | An exact-route read-only review within a native parent capability | The Mac only: requires the launched native parent’s private process capability; never exposed to remote devices | — |
| `auto.bridge.review_routes` | Observed read-only reviewer routes within a native parent capability | The Mac only: requires the launched native parent’s private process capability; never exposed to remote devices | — |
| `auto.bridge.submit` | An Auto parent's request to delegate a work unit (run-bound bridge) | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `auto.decision.replay` | Replay a recorded Auto decision from its inputs | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `auto.dispatch` | Choose a route for a work unit and launch its child | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `auto.mode.get` | Whether Auto Mode is on | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `auto.mode.set` | Turn Auto Mode on or off | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `auto.models.refresh` | Read an account's model catalog (metadata only, no model turn) | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `auto.opencode.local.inspect` | Inspect OpenCode's local model endpoints | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `auto.quota.list` | Recorded quota readings | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `auto.quota.refresh` | Read an account's quota (Codex) or its identity and plan (Claude), no model turn | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `auto.quota.state` | One account's quota state for a model | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `auto.root.preview` | The route Auto would choose for a new task | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `auto.start` | Start a task on the route Auto chooses | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `auto.tools.inspect` | An account's tool inventory in a repository | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `auto.usage.clear` | Clear the local learning history | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `auto.usage.export` | Export the local learning history | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `auto.usage.list` | Recorded usage measurements | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `auto.usage.summary` | A summary of the local learning history | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `auto.usage.thread.list` | Recorded thread usage estimates | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `auto.usage.thread.refresh` | Read a finished thread's usage estimate | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `auto.usage.work.list` | Recorded work observations | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `broker.envelopes` | The one broker ledger of reports, asks and claims | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `claims.ledger` | The one claim ledger of paths owned by agents and Swarm jobs | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `client.preferences.get` | Read shared local editor defaults and pinned Agents | The Mac only: presentation preferences belong to the local editor clients | — |
| `client.preferences.set` | Update primary or Agent defaults and one pin without changing account policy | The Mac only: only local-owner connections may change editor defaults | — |
| `continuity.notice` | Dismiss the first-use notice | The Mac only: it describes the Mac's own windows | — |
| `continuity.prefetch_offer` | Offer to download a local model ahead of time | The Mac only: it changes what runs on the Mac and how much of its memory is used | — |
| `continuity.test_age` | Age a wait (tests only) | The Mac only: a test hook | — |
| `continuity.test_clock` | Move the way back's simulated clock (tests only) | The Mac only: a test hook | — |
| `continuity.ui` | The first-use notice's state in VS Code | The Mac only: it describes the Mac's own windows | — |
| `daemon.background_notice` | Post the background notice | The Mac only: it belongs to the Mac's own notifications | — |
| `daemon.deploy.cancel` | Cancel the owning installer lease and reopen admissions | The Mac only: requires the persistent local installer connection | — |
| `daemon.deploy.commit` | Commit the owning installer lease and stop the idle daemon | The Mac only: requires the persistent local installer connection | — |
| `daemon.deploy.prepare` | Lease an idle daemon and close new work admissions | The Mac only: requires the persistent local installer connection | — |
| `daemon.shutdown` | Stop the daemon | The Mac only: a phone that stopped the daemon could not start it again | — |
| `daemon.stop_all` | Stop every agent and the daemon | The Mac only: it stops the daemon; a phone uses runs.stop_all | — |
| `daemon.test_notice` | Post a test notification on the Mac | The Mac only: it belongs to the Mac's own notifications | — |
| `desktop.open.result` | Report the outcome of a confirmed desktop launch | The Mac only: only the desktop connection that received the request may complete it | — |
| `gateway.approve_address` | Allow one recently observed phone address | The Mac only: only the Mac owner approves incoming addresses | — |
| `gateway.device_rename` | Rename a device | The Mac only: devices are managed on the Mac | — |
| `gateway.device_revoke` | Revoke a device | The Mac only: a phone that could manage devices could let another one in | — |
| `gateway.device_scope` | Change a device's scope | The Mac only: a phone could raise its own scope | — |
| `gateway.devices` | Paired devices | The Mac only: devices are managed on the Mac | — |
| `gateway.disable` | Turn phone access off | The Mac only: phone access is switched on the desktop only | — |
| `gateway.enable` | Turn phone access on | The Mac only: phone access is switched on the desktop only | — |
| `gateway.pair_cancel` | Close pairing | The Mac only: pairing starts on the Mac | — |
| `gateway.pair_confirm` | Accept or decline a phone that asked to pair | The Mac only: the owner confirms on the Mac | — |
| `gateway.pair_start` | Open pairing and return the pairing code | The Mac only: pairing starts on the Mac | — |
| `gateway.settings` | Read or change gateway settings | The Mac only: phone access is managed on the Mac | — |
| `gateway.standalone` | Apply standalone Tailnet defaults while preserving saved phone access | The Mac only: only the Mac can configure phone access | — |
| `gateway.status` | Phone access: on or off, port, connected phones | The Mac only: phone access is managed on the Mac | — |
| `harness.install` | Try installing a pinned agent tool again after its install failed | The Mac only: it downloads and installs a program on the Mac | — |
| `harness.session.open` | Open a session started in plain Claude Code or Codex as an agent waiting for your message, with the earlier conversation in its chat; its next message resumes that session (G5) | The Mac only: they read the session files Claude Code and Codex keep on this Mac; the files never leave it | — |
| `harness.sessions` | Past Claude Code and Codex sessions of each account in these folders, newest first: the first prompt, when, the folder, the branch and how many messages (G5) | The Mac only: they read the session files Claude Code and Codex keep on this Mac; the files never leave it | — |
| `limits.log` | The local limit log summed up: each usage limit, what Overseer decided and how the next turn went | The Mac only: the limit log stays on the Mac | — |
| `local.approve` | Approve a local model download | The Mac only: it changes what runs on the Mac and how much of its memory is used | — |
| `local.load` | Load a local model into memory | The Mac only: it changes what runs on the Mac and how much of its memory is used | — |
| `local.pick` | Choose the local model | The Mac only: it changes what runs on the Mac and how much of its memory is used | — |
| `local.pull` | Download a local model | The Mac only: it changes what runs on the Mac and how much of its memory is used | — |
| `local.pull_cancel` | Cancel a local model download | The Mac only: it changes what runs on the Mac and how much of its memory is used | — |
| `local.unload` | Unload a local model | The Mac only: it changes what runs on the Mac and how much of its memory is used | — |
| `menubar.snapshot` | Everything the Mac menu-bar item shows, in one read | The Mac only: the menu-bar item is the Mac's own surface (AC-262); the phone reads state and events | — |
| `mlx.download` | Download an approved model into Overseer's private MLX model folder | The Mac only: it changes what runs on the Mac and how much of its storage is used | — |
| `mlx.install` | Install MLX-LM in Overseer's private runtime folder | The Mac only: it changes what runs on the Mac and how much of its storage is used | — |
| `mlx.start` | Start MLX-LM with an approved local model | The Mac only: it changes what runs on the Mac and how much of its memory is used | — |
| `mlx.stop` | Stop the MLX-LM server that Overseer started | The Mac only: it changes what runs on the Mac and how much of its memory is used | — |
| `mods.bind` | Set a pinned text Mod binding | The Mac only: local owner control; phone inspection is read-only | — |
| `mods.compare.advance` | Start or settle the next frozen Compare Mods arm | The Mac only: local owner control; one retained attempt per arm | — |
| `mods.compare.cancel` | Cancel pending Compare Mods arms | The Mac only: local owner control | — |
| `mods.compare.create` | Create a frozen local Compare Mods experiment | The Mac only: local owner control; prompts and account identifiers remain on the Mac | — |
| `mods.git_hook` | Run a run's Mods v2 git hook programs in the sandbox and say whether the git operation may go ahead | The Mac only: private capability endpoint for a run's git hook dispatcher | — |
| `mods.install` | Manage owner-confirmed text Mods | The Mac only: local owner control; phone inspection is read-only | — |
| `mods.original` | Recover a run-scoped original tool result | The Mac only: private capability endpoint for a local harness adapter | — |
| `mods.preview` | Manage owner-confirmed text Mods | The Mac only: local owner control; phone inspection is read-only | — |
| `mods.remove` | Manage owner-confirmed text Mods | The Mac only: local owner control; phone inspection is read-only | — |
| `mods.skills.list` | List the skills an agent on one tool, account and repository finds, one row per skill | The Mac only: skill folders are read on the Mac | — |
| `mods.skills.versions.add` | Add a version (the text of a SKILL.md) to a skill | The Mac only: skill versions are kept on the Mac | — |
| `mods.skills.versions.get` | A skill's versions in serving order and the one served next | The Mac only: skill versions are kept on the Mac | — |
| `mods.skills.versions.remove` | Remove added versions of a skill; its own .md stays | The Mac only: skill versions are kept on the Mac | — |
| `mods.transform` | Apply a run-scoped native result transformer | The Mac only: private capability endpoint for a local harness adapter | — |
| `mods.unbind` | Remove a text Mod scope override | The Mac only: local owner control; phone inspection is read-only | — |
| `notices.get` | Which agent moments become Mac notifications | The Mac only: it belongs to the Mac's own notifications | — |
| `notices.set` | Choose which agent moments become Mac notifications | The Mac only: it belongs to the Mac's own notifications | — |
| `ollama.install` | Install Ollama | The Mac only: it changes what runs on the Mac and how much of its memory is used | — |
| `ollama.start` | Start Ollama | The Mac only: it changes what runs on the Mac and how much of its memory is used | — |
| `ollama.stop` | Stop Ollama | The Mac only: it changes what runs on the Mac and how much of its memory is used | — |
| `overseer.queue_change` | Edit or remove an undelivered message to Overseer | The Mac only: only the desktop owner may change the desktop queue | — |
| `overseer.token` | A token for an agent's Overseer tools | The Mac only: it is for the agents' own Overseer tools, never a phone | — |
| `overseer.tool` | Run one of Overseer's tools for an agent | The Mac only: it is for the agents' own Overseer tools, never a phone | — |
| `overseer.tools` | The Overseer tools an agent may use | The Mac only: it is for the agents' own Overseer tools, never a phone | — |
| `profile.login_command` | The sign-in command for a terminal | The Mac only: it needs a terminal on the Mac; a phone uses profile.device_login | — |
| `repo.add` | Add a local Git repository to Overseer's projects | The Mac only: names a folder on the Mac; added from the Mac or by Overseer chat | — |
| `review.seen` | Share the reviewed marks VS Code keeps, so every surface counts "to review" the same | The Mac only: written by VS Code and the TUI on the Mac (AC-262, T-26); the phone reads the marks through state | — |
| `run.delegate` | Delegate a work unit from a run (managed child) | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `run.queue_edit` | Edit a queued message for an agent | The Mac only: only the desktop owner may edit queued messages | — |
| `run.request.external` | Open the exact external step for one current native request without answering it | The Mac only: external authorization URLs stay private to the trusted Mac owner | — |
| `run.result` | A managed child's result | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `run.setup.resolve` | Answer an agent whose worktree setup failed: continue without it, run it again, or stop | The Mac only: a new worktree's setup is answered on the Mac; the phone can stop the agent | — |
| `settings.account.set` | Allow or exclude one account for Auto and Continuity | The Mac only: automatic account defaults are set on the Mac | — |
| `settings.get` | Continuity settings | The Mac only: continuity is set on the Mac | — |
| `settings.local_model.set` | Allow or exclude one local model from automatic fallback | The Mac only: automatic local-model defaults are set on the Mac | — |
| `settings.set` | Change Continuity settings | The Mac only: continuity is set on the Mac | — |
| `swarm.ack` | Acknowledge a Swarm message | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.admit` | Admit a Swarm job on a target (booking included) | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.artifact.put` | Store a Swarm worker's artifact | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.attempt.confirm_exit` | Confirm a Swarm attempt's process exit | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.attempt.register` | Register a Swarm attempt | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.availability.observe` | Record a Swarm availability snapshot | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.benefit.commit` | Commit a Swarm run's benefit estimate | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.benefit.preview` | Preview a Swarm run's benefit estimate | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.claim` | Claim a Swarm resource | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.complete` | Complete a Swarm run with its checks | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.conflict.open` | Open a Swarm conflict | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.conflict.resolve` | Resolve a Swarm conflict | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.conflicts` | A Swarm run's conflicts | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.context.get` | A Swarm job's context | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.context.grant` | Grant a Swarm job access to an artifact | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.context.revoke` | Revoke a Swarm job's access to an artifact | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.coverage` | A Swarm run's coverage | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.create` | Create a Swarm run | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.deadline.extend` | Extend a Swarm run's deadline | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.decide` | Accept or reject a Swarm job's result | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.direct` | Send a Swarm director's message | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.director.claim_batch` | Claim a batch of a director's inbox | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.director.complete_batch` | Complete a director's inbox batch | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.director.launch` | Launch a Swarm director | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.director.owner.begin` | Begin a Swarm director's ownership | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.director.owner.expire_due` | Expire due Swarm director ownerships | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.director.owner.refresh_linked` | Refresh linked Swarm director ownerships | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.director.owner.renew` | Renew a Swarm director's ownership | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.director.recover` | Recover a Swarm director | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.director.summary` | A Swarm director's summary | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.dispatch.next` | Dispatch the next Swarm job | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.effect.begin` | Begin a Swarm job's external effect | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.effect.reconcile` | Reconcile a Swarm job's external effect | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.estimate.revoke` | Revoke a Swarm estimate | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.finding.merge` | Merge Swarm findings | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.finding.record` | Record a Swarm finding | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.findings` | A Swarm run's findings | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.get` | One Swarm run | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.integrate` | Integrate a Swarm job's patch | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.job.deadline.persist_due` | Persist due Swarm job deadlines | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.jobs` | A Swarm run's jobs | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.limit.set` | Change a Swarm run's worker limit | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.list` | Swarm runs | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.messages` | A Swarm run's messages | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.native_director.get` | Whether the native Swarm director is on | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.native_director.set` | Turn the native Swarm director on or off | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.off` | Turn Swarm off for a run | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.partial` | Record a Swarm worker's partial result | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.pause` | Pause a Swarm run | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.plan` | Record a Swarm run's plan | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.policy.preview` | Preview a Swarm policy | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.policy.set` | Set a Swarm policy | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.redirect.persist_due` | Persist due Swarm redirects | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.report` | A Swarm worker's report | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.report.final` | A Swarm run's final report | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.reproduce` | Reproduce a Swarm finding | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.requirements.change` | Change a Swarm run's requirements | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.resume` | Resume a Swarm run | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.revise` | Revise a Swarm run's plan | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.route.replay` | Replay a Swarm route decision | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.schedule.next` | Schedule the next Swarm admission | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.start` | Start a Swarm run from one read-back | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.stop` | Stop a Swarm run | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.storage.limit_pages` | Limit Swarm storage pages (test) | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.storage.recover` | Recover Swarm storage | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.storage.status` | Swarm storage status | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.targets.set` | Set a Swarm run's targets | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.verify` | Run a Swarm verification | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.worker.brief` | A Swarm worker's brief | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.worker.launch` | Launch a Swarm worker | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.worker.liveness` | A Swarm worker's liveness | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.worker.liveness.poll` | Poll Swarm worker liveness | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.worker.liveness.sample` | Sample a Swarm worker's liveness (test) | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `swarm.worker.reconcile` | Reconcile a Swarm worker's exit | The Mac only: auto routing and Swarm come to the phone later (the partial merge, AC-204) | — |
| `ui.focus` | Which agent a window on the Mac is looking at | The Mac only: it describes the Mac's own windows | — |
| `ui.window` | Report focus and the selected local editor URI scheme | The Mac only: requires the recognized persistent local editor connection | — |
| `voice.answer` | Answer by voice | The Mac only: voice Mode (Gate R) listens and speaks on the Mac; the phone remote has no voice, as the owner chose | — |
| `voice.cancel` | Stop what Voice Mode is doing | The Mac only: voice Mode (Gate R) listens and speaks on the Mac; the phone remote has no voice, as the owner chose | — |
| `voice.download` | Download a voice | The Mac only: voice Mode (Gate R) listens and speaks on the Mac; the phone remote has no voice, as the owner chose | — |
| `voice.focus` | Which agent Voice Mode speaks for | The Mac only: voice Mode (Gate R) listens and speaks on the Mac; the phone remote has no voice, as the owner chose | — |
| `voice.get` | Voice Mode's settings | The Mac only: voice Mode (Gate R) listens and speaks on the Mac; the phone remote has no voice, as the owner chose | — |
| `voice.preview` | Say one line in a voice | The Mac only: voice Mode (Gate R) listens and speaks on the Mac; the phone remote has no voice, as the owner chose | — |
| `voice.read_back` | Read an agent's answer aloud on the Mac | The Mac only: voice Mode (Gate R) listens and speaks on the Mac; the phone remote has no voice, as the owner chose | — |
| `voice.requests` | What Voice Mode is waiting to hear | The Mac only: voice Mode (Gate R) listens and speaks on the Mac; the phone remote has no voice, as the owner chose | — |
| `voice.say` | Say something to Voice Mode | The Mac only: voice Mode (Gate R) listens and speaks on the Mac; the phone remote has no voice, as the owner chose | — |
| `voice.set` | Change Voice Mode's settings | The Mac only: voice Mode (Gate R) listens and speaks on the Mac; the phone remote has no voice, as the owner chose | — |
| `voice.simulate` | Simulate speech for tests | The Mac only: voice Mode (Gate R) listens and speaks on the Mac; the phone remote has no voice, as the owner chose | — |
| `voice.speak` | Speak a text aloud on the Mac | The Mac only: voice Mode (Gate R) listens and speaks on the Mac; the phone remote has no voice, as the owner chose | — |
| `voice.voices` | The Mac's voices for Overseer's speech, and the one it picks by itself | The Mac only: voice Mode (Gate R) listens and speaks on the Mac; the phone remote has no voice, as the owner chose | — |
<!-- phone-capabilities:end -->

## Project documents

- [Main RFC](docs/overseer-rfc.md): the product and every acceptance criterion with its Verify clause.
- [Agent program compatibility](docs/compatibility.md): what each of Claude Code, Codex, OpenCode and Antigravity supports.
- The app: [Agent view and grid](docs/rfcs/agent-surfaces.md), [window layout](docs/rfcs/workspace-layout.md), [orchestrator UI](docs/rfcs/orchestrator-ui.md), the [VSCodium-based app](docs/rfcs/standalone-vscodium.md) and [leaving Electron](docs/rfcs/leaving-electron.md) (design).
- Overseer itself: [Overseer, the orchestrating agent](docs/rfcs/orchestrator.md), [Auto](docs/rfcs/auto-mode.md) and [Swarm](docs/rfcs/swarm-mode.md).
- Accounts: [account governance](docs/rfcs/account-governance.md), [account groups](docs/rfcs/account-groups.md) and [Claude credentials](docs/rfcs/claude-credentials.md).
- [Continuity: offline mode and local models](docs/rfcs/offline-mode.md).
- Mods: [design](docs/rfcs/mods.md), [hooks and packages](docs/rfcs/mods-hooks.md) and the [bundled mods](docs/mods.md).
- The phone: [phone remote](docs/rfcs/phone-remote.md) and its [wire format](docs/rfcs/phone-remote-protocol.md).
- [Terminal app](docs/rfcs/tui.md), [Voice Mode](docs/rfcs/voice-mode.md), [Audio Mode](docs/rfcs/audio-mode.md) and [Mac notifications](docs/rfcs/native-notifications.md).
- [Dev instances and deploys](docs/rfcs/dev-instance.md).

The design targets macOS and Linux; only macOS is verified. Phone access away from your own
network (a relay), Windows and remote SSH are later milestones.

## License

Overseer is free and open source. Except where noted (in `REUSE.toml`, `THIRD_PARTY_NOTICES.md` or
in individual files), everything in this repository is dual-licensed under either:

* MIT License ([LICENSE-MIT](LICENSE-MIT) or [http://opensource.org/licenses/MIT](http://opensource.org/licenses/MIT))
* Apache License, Version 2.0 ([LICENSE-APACHE](LICENSE-APACHE) or [http://www.apache.org/licenses/LICENSE-2.0](http://www.apache.org/licenses/LICENSE-2.0))

at your option.

The third-party software and files Overseer includes, with their licence texts, are in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md); [docs/licenses/COVERAGE.md](docs/licenses/COVERAGE.md)
lists every shipped package and file with its licence and how it was checked
([docs/release/licenses.md](docs/release/licenses.md)).

### Your contributions

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to send a change and sign it off.

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in the
work by you, as defined in the Apache-2.0 license, shall be dual licensed as above, without any
additional terms or conditions.
