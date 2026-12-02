# Side RFC: Overseer develops Overseer — the dev daemons feature, production and deploy (Gate T)

> **VS Code is retired.** `scripts/dev code` (an isolated VS Code pinned to a dev daemon) and its scenario are removed; the UI on a dev daemon is the standalone app (`just dev`). What follows about `scripts/dev code` is history.

Status: requested by the owner. Criteria: AC-206 to AC-215 in the main RFC
([Gate T](../overseer-rfc.md#gate-t--overseer-develops-overseer-added-by-the-owner)).
The goal is dev-instance-goal.md. Built in four stages, each its own
pull request, each merged before the next starts: the production guard (`claude/prod-guard`),
the dev daemons tooling (`claude/dev-instance`), guided owner tests (`claude/guided-tests`) and
the deploy (`claude/deploy`).

**The name: "dev daemons".** *The dev daemons feature* runs developer versions
of Overseer (a daemon, and VS Code, the TUI or a simulator pointed at it) without colliding with
each other or with the production extension the owner has installed. One dev daemon is also called
an instance: it has a name `x` and runs as `dev-x`.

## Why

An agent working on Overseer needs its own running copy of it: a daemon built from its checkout, with
the app, the TUI or the phone pointed at that daemon, isolated from the installed one. Asked to build
Overseer, it should be able to make that development copy by itself.

The core case: **the owner develops Overseer while using it.** The installed daemon, the owner's
VS Code and the paired phone keep running normally, and agents, started from that very Overseer,
build and test dev daemons beside them, automatically and without asking. It works like
deployment stages: environments with one deliberate promotion path.

## Environments

| | **dev** | **production** |
| --- | --- | --- |
| What | any number of named instances an agent builds and tests from a checkout | the owner's installed Overseer |
| Who starts it | any agent, without asking (`scripts/dev`) | the owner (VS Code, the TUI, the phone) |
| Lifetime | disposable (`scripts/dev clean`) | kept; data and logins are the owner's |
| Changes by | rebuilding from any checkout | **deploy** only |

**Deploy** is the only path from dev to production: a pull request is merged to `main` (AC-146),
then `scripts/deploy` builds from `main` and installs it for the owner. Nothing else reaches
production.

The owner set the order: **first, production can never point at a dev version; only then may
anyone open dev versions; then deploy.**

## Stage 1 — the production guard (AC-212, and AC-213 after pull request #10)

### What is production

- **The extension** installed in the owner's standard VS Code extensions folder
  (`~/.vscode/extensions`; `~/.vscode-insiders/extensions` for Insiders). An extension loaded from
  any other folder (`code --extensions-dir …`: the UI test harness, dev profiles) is not
  production and keeps today's behaviour.
- **The TUI** when no dev marker file sits next to its binary.
- **The daemon** those two start.

### The dev marker

Everything dev is marked, explicitly, in two ways:

1. `OVERSEER_INSTANCE=dev-<name>` in a dev daemon's environment (`<name>`:
   `[a-z0-9][a-z0-9-]{0,31}`);
2. a file `overseer-dev-instance` (its content: `dev-<name>`) next to the binaries `scripts/dev`
   copies into an instance folder.

A daemon is **dev** when either marker is present.

### A dev build refuses the production home

A dev daemon refuses to serve (exit code 4, one clear line) unless `OVERSEER_INSTANCE` is
`dev-<name>` (and matches the marker file when both exist), `OVERSEER_HOME` is set, its data
folder is not the standard one, and its socket is neither the standard socket nor inside the
standard long-path fallback folder (`/tmp/overseer-<uid>/`). It checks before it creates any
folder. It reports its instance in `hello` and skips the notifier's LaunchServices registration.

### Production refuses anything marked dev

Production clients (the extension and the TUI as defined above):

- **use the standard instance even with dev variables leaked into their environment.** They
  ignore `OVERSEER_HOME`, `OVERSEER_SOCKET` and `OVERSEER_INSTANCE` in their own environment and
  remove them from the environment of every daemon command they run (`socket-path`, `serve`).
  Example: VS Code opened with `code .` from a terminal where `scripts/dev env` was evaluated
  still reaches the owner's daemon. The TUI's explicit `--home DIR` flag is a deliberate choice
  and still works (its tests use it);
- **never start or ask a daemon binary that carries the dev marker** (`overseer.daemonPath`,
  `OVERSEERD`, `--daemon`); they say which binary and why;
- **refuse a daemon whose `hello` reports an instance**: they disconnect at once, do not retry
  into it and say so.

The extension's dev pin settings (stage 2) are ignored in production and are `machine`-scoped,
so a repository's `.vscode/settings.json` (this repository, opened in the owner's VS Code)
cannot set them.

Why these rules and not a container or a build flag: the environment is what leaks (a terminal,
a launcher), so production must not trust it; the extensions folder is what VS Code itself uses
to separate installations, and it is what the test harness already changes; a marker next to
the copied binaries needs no second build of the daemon.

### The phone (AC-213, after pull request #10)

The phone app finds the Mac by Bonjour (`_overseer._tcp`, `fp=` in TXT) or a typed address.
Production side: the release app browses only `_overseer._tcp` and refuses a gateway whose
handshake reports a dev instance, even at a typed address; a dev daemon's gateway never
advertises `_overseer._tcp` (only `_overseer-dev._tcp` with `inst=dev-<name>`, and only with
`--mdns`) and reports its instance in the handshake. `phone/` and the gateway are being
finished in pull request #10 by another agent and are not edited here.

## Stage 2 — the dev daemons tooling (AC-206 to AC-211)

### Isolation on the Mac ("containerized")

A real container cannot host what Overseer is on the Mac: VS Code's window, macOS notifications
(LaunchServices must launch the notifier), the keychain the harnesses keep their logins in, the
iOS simulator, and Bonjour on the host network. Docker on macOS runs a Linux VM, so none of those
reach it. **Decision:** isolation on the Mac is a separate:

| Piece | Production | Dev instance `x` |
| --- | --- | --- |
| Data folder | `~/Library/Application Support/Overseer` | `<dev root>/x/home` (`OVERSEER_HOME`) |
| Socket | `<data>/run/overseerd.sock` (or `/tmp/overseer-<uid>/…`) | `<dev root>/x/overseerd.sock` (`OVERSEER_SOCKET`) |
| Binaries | inside the installed extension | copied to `<dev root>/x/bin/` with the dev marker |
| VS Code | the owner's profile and extensions | `<dev root>/x/vscode/profile`, `…/extensions` |
| Gateway (phone) | port 47810, `_overseer._tcp` | its own free port and key; `_overseer-dev._tcp` with `inst=dev-x`, off unless `--mdns` |
| Harness logins | the owner's | none (fixture harnesses) unless `--owner-logins` for this instance |
| Notifications | the Overseer notifier ("Overseer", opens the installed app) | a log file in the instance folder; with `--notifier` (`just dev`), Overseer Dev's own notifier ("Overseer Dev", opens that pair's own Overseer Dev) |
| Ollama | the owner's server | none (pointed at a closed port) |

The dev root is `~/.overseer-dev` (or `OVERSEER_DEV_ROOT`), outside production's folder.

**Later step (not in Gate T):** a real Linux container (Docker) for the daemon, the TUI and the
Rust and extension unit tests, `scripts/dev up --container`, which also gives AC-41 (Linux) its
first environment. It cannot run VS Code UI scenarios or the phone simulators and does not
replace the Mac isolation above.

### One command: `scripts/dev`

```
scripts/dev up     --name x [--repo <path>] [--release] [--no-build] [--restart] [--owner-logins] [--mdns] [--json]
scripts/dev down   --name x [--keep-clients]   stop its daemon and agents (and its VS Code and TUI)
scripts/dev status --name x [--json]           what runs, where, from which commit
scripts/dev list   [--json]                    every instance under the dev root
scripts/dev logs   --name x [-f]               the daemon's log
scripts/dev ctl    --name x <method> [json]    one request to that instance's daemon
scripts/dev env    --name x                    shell lines that point a dev tool at it
scripts/dev tui    --name x [--dry-run]        the instance's TUI pointed at it
scripts/dev phone  --name x --platform ios|android   the simulator app pinned to it (after #10)
scripts/dev clean  --name x | --all            down, then remove the instance folder(s)
```

- `up` builds `overseerd` and `overseer-tui` from the checkout (`cargo build`, debug unless
  `--release`), **copies** them into the instance's `bin/` with the dev marker (replacing files by
  rename, so rebuilding never changes a running daemon's binary), starts the daemon detached with
  the instance environment, waits for `hello`, and prints one block: name, repo, commit (and
  whether the tree was dirty), pid, socket, data folder, gateway port, logins mode, and the next
  commands. `--json` prints the same as JSON. `up` on a running instance says so and changes
  nothing; `--restart` rebuilds and restarts it (agents keep running and are reattached; open
  windows reconnect).
- Instance metadata lives in `<dev root>/x/instance.json`; `list` and `status` read it and check
  that the pid and socket are alive.
- `down` stops the instance's agents and daemon (`daemon.stop_all`), then its VS Code windows and
  TUI (unless `--keep-clients`), then anything still running from the instance folder.
- `clean --all` is the one-line way to leave nothing behind.

### Safety

- **Refusals in the script:** a name that is not `[a-z0-9][a-z0-9-]{0,31}`; a dev root inside
  production's folder; a socket path equal to production's or under `/tmp/overseer-<uid>/`; a
  socket path over 100 bytes (it names a shorter `OVERSEER_DEV_ROOT`); a `--repo` that is not an
  Overseer checkout. Inherited `OVERSEER_*` variables are dropped before the instance's are set.
- **The daemon's own refusals** are stage 1's: a dev daemon never opens the production home.
- **Logins:** by default the Claude harness is the repository's fixture, Codex and OpenCode are
  disabled, the "desktop" logins point at an empty folder inside the instance
  (`OVERSEER_SYSTEM_HOME`) and Ollama at a closed port. `--owner-logins` (per instance,
  recorded in `instance.json` and shown by `status`) uses the real harnesses with the owner's
  logins; paid turns then follow `AGENTS.md`. Nothing is ever signed in or out by `scripts/dev`.
- **Never production:** no command stops, restarts, reinstalls or connects to the production
  daemon; `down` and `clean` act only on pids, sockets and folders recorded for that instance.
  `code` installs only with `--user-data-dir` and `--extensions-dir` inside the instance folder.

### One-way isolation

Production needs nothing from dev daemons, knows nothing about them and never talks to one.
All awareness is on the dev side: nothing in the daemon or the TUI reads the dev root; dev
sockets are never in production's runtime folder or its fallback; no file is shared; dev
instances never advertise `_overseer._tcp`.

### VS Code pointed at an instance

`scripts/dev code --name x` builds the VSIX from the checkout (`node extension/scripts/package.js`,
or `--vsix <file>`), installs it into the instance's own profile and extensions folders, writes
the profile's settings and opens VS Code with them:

- `overseer.daemonPath`: the instance's `bin/overseerd`;
- `overseer.daemonSocket`: the instance's socket;
- `overseer.devInstance`: `dev-x` (the status bar reads **Overseer dev-x**, the window title
  starts with `[dev-x]`).

With `overseer.daemonSocket` set (only honoured outside the standard extensions folder), the
extension connects only to that socket and checks that `hello` reports `dev-x`. It never starts
a daemon and never falls back to another socket: when the instance is not running it says
*"Dev instance dev-x is not running (socket …). Start it with `scripts/dev up --name x`."* and
keeps retrying the same socket, so `scripts/dev up --restart` is picked up by open windows.

### Overseer Dev pointed at an instance: `just dev`

The owner's rules for this are in the README, ["How Overseer runs"](../../README.md#how-overseer-runs):
production is the only unpaired process; every dev instance is an app and a daemon that start and
close together, as many as you like, containerized and marked "!".

`just dev`, run in any checkout or worktree with no flags, is `node scripts/dev-app` there:

1. **The name.** `live` for `.claude/worktrees/live` (dev-live keeps its data), `main` for the main
   checkout, else the worktree's folder name, lower-cased to `[a-z0-9-]`, up to 32 (a folder called
   `overseer`, as Codex worktrees are, goes by its parent's name; another folder called `live` or
   `main` becomes `live-wt` or `main-wt`). `scripts/dev-app-instance.js nameFor`.
2. **The daemon.** `scripts/dev up --name NAME --repo <checkout> --restart --vault --notifier`:
   built (cargo only rebuilds what changed) and started, or restarted on the latest code. Its own
   data, socket, gateway port and login vault; the menu bar item shows it with "!".
3. **The checkout's extension** is made ready: its review bundle (`extension/branch-diff/dist`) is
   built when missing or older than its sources (`npm ci` of the locked review tools first when
   they are missing). The other helpers (listener, menu bar) are built by `scripts/dev up`.
4. **Its own app.** `<dev root>/NAME/app/Overseer Dev ! NAME.app` is an APFS clone of the built
   Overseer Dev (`~/Applications/standalone-overseer-next`), made again when that is rebuilt and
   the copy is closed: named "Overseer Dev ! NAME" (Dock, ⌘-Tab), bundle id
   `com.beelol.overseer.dev.NAME`, URL scheme `overseer-dev-app-NAME` (in its
   Info.plist and product.json), re-signed ad hoc and registered with LaunchServices. Its launcher
   runs the checkout's `extension/` in Development mode with its own profile, shared data and
   extensions folders in `<dev root>/NAME/app` (live uses Overseer Dev's own profile, the one
   the app opened from the Dock uses), however it is opened. `scripts/dev clean --name NAME` unregisters and removes
   it with the rest of the instance.
5. **The pin.** It opens with `OVERSEER_DEV_APP_SOCKET`, `OVERSEER_DEV_APP_INSTANCE` and
   `OVERSEER_DEV_APP_DAEMON` (and the `scripts/dev env` variables, so its terminals reach the same
   daemon). The extension honours them only in Development mode inside a standalone app
   (`standaloneDevPin`); a packaged extension never reads them. It then titles its windows
   "… — Overseer Dev ! NAME" (`window.title` in its profile) and its status bar reads
   "Overseer ! NAME". When the daemon is not running it says so ("Dev daemon dev-NAME is not
   running") and reconnects when it is back; it never starts or reaches another daemon.
6. **Paired.** A detached watcher runs `scripts/dev down --name NAME` when the app quits, and
   `scripts/dev down` ends everything running from the instance folder, the app included.
7. **Again in the same checkout:** the daemon restarts and the open app comes forward (a second
   launch with the same profile hands over to it). Other checkouts' pairs are untouched. For live
   only, an Overseer Dev opened from the Dock uses the same profile: `just dev` asks to quit it first.

Links and notifications open the pair's own app: a dev daemon's links use
`overseer-dev-app-NAME:` (`client_preferences::dev_app_scheme_for`), the app reports that
scheme as its host, the dev notifier opens it only in `com.beelol.overseer.dev.NAME`, and
the menu bar item opens it by its scheme.

Owner checks (`scripts/dev test`, `prepare.app`) open the same kind of copy, "Overseer Dev !
check-NAME", on the check's own checkout, without the watcher.

`just dev-rebuild` rebuilds the base app, only for native or bootstrap changes; each pair picks it up
the next time it opens.

### Real notifications for Overseer Dev (`--notifier`)

`scripts/dev up --notifier` (what `just dev` runs for every pair; kept by later ups until `clean`)
posts the dev daemon's notifications for real, fully apart from production's:

- **Its own notifier.** `extension/notifier/build.js --variant dev` builds
  `<dev root>/notifier/Overseer Dev Notifier.app` from the checkout (only when its code or icon
  changed) and `scripts/dev` registers that copy with LaunchServices. Bundle id
  `com.beelol.overseer.notifier.dev`, name **Overseer Dev**: macOS shows "Overseer Dev" on the
  banner and keeps its own switch and history in *System Settings → Notifications*. One copy
  serves every dev daemon; `clean --all` unregisters and removes it. Production's notifier, its
  registration and its settings are never touched.
- **Clicks open the pair's own Overseer Dev.** A dev daemon's links use its own app's scheme,
  `overseer-dev-app-NAME:` (above), and production's never use a dev scheme
  (`client_preferences::link_scheme_for`). Each notifier opens only the schemes its bundle names
  (`OverseerURLSchemes` in its Info.plist), in that scheme's own app by bundle id: the dev copy only
  Overseer Dev (`com.beelol.overseer.dev`, and `…dev.NAME` for `overseer-dev-app-NAME`),
  production's only the installed Overseer.
- **Each daemon its own notifier.** A dev daemon posts only through a notifier whose bundle id is
  the dev one, and never falls back to `osascript` (that banner would be Script Editor's);
  production and test daemons refuse the dev notifier.
- **Nothing visible from tests.** Every other dev daemon still writes `notifications.log`; under
  `scripts/test-all` (`OVERSEER_TEST_RUN`) `--notifier` is ignored unless the test names a
  stand-in (`OVERSEER_DEV_NOTIFIER_APP`), which runs directly, never through LaunchServices. Test
  productions keep `scripts/deploy --skip-notifier-registration`.
- **Permission.** The first post asks macOS for permission for "Overseer Dev"; that click is the
  owner's. Until then the daemon records `overseer-notifier (permission not answered yet)` and
  posts nothing else.

Each checkout's Overseer Dev reloads whenever its files change; it is unstable by design. Working in or on it, decide for yourself how to avoid breaking the app you are running in. Every `just dev` pair uses its own account vault (`scripts/dev up --vault`): accounts are added in that Overseer Dev and never shared with production or another pair. The vault holds each harness's default login inside the instance: Claude's `CLAUDE_CONFIG_DIR`, Codex's `CODEX_HOME`, and OpenCode's config, data and auth folders under `logins/opencode` (the daemon gets it as `OVERSEER_OPENCODE_HOME` and gives OpenCode that folder as its HOME and XDG folders).

Every other dev or test daemon (its `OVERSEER_HOME` is not production's) keeps OpenCode's desktop login in `<OVERSEER_HOME>/logins/opencode` too, unless it was given a fixture desktop home (`OVERSEER_TEST_SYSTEM_HOME`, OpenCode's default layout under it) or started with its own XDG folders. It never uses `~/.config/opencode` or `~/.local/share/opencode`, and two daemons never share one.

### The TUI

`scripts/dev tui --name x` runs the instance's `bin/overseer-tui --daemon bin/overseerd` with the
instance environment (a dev TUI, marked, honours it), after checking the instance is up.

### The phone, on the simulators (AC-210, after pull request #10)

Each dev daemon gets its own gateway port (`up` picks a free one from 47900 up and sets
`OVERSEER_GATEWAY_PORT`), its own gateway key (in its data folder, so its own `fp`), and no
advertising (`OVERSEER_GATEWAY_MDNS=off`) unless `--mdns`. `scripts/dev phone --name x --platform
ios|android` launches the installed simulator build with the instance's address as a launch
argument (iOS simulator: `127.0.0.1:<port>`; Android emulator: `10.0.2.2:<port>`), the way
`phone/e2e/lab.mjs` already runs its own daemon with mDNS off and the `manual-address` flow types
an address. Dev builds of the app accept an instance filter for `_overseer-dev._tcp`; release
builds never do (AC-213). Until #10 merges, `scripts/dev phone` prints the address to type.

## Stage 3 — guided owner tests (AC-215)

Owner request: the owner says to any agent "let's start the voice mode test" (or any
owner check a gate lists), and the agent runs it for them in a dev daemon:

1. starts a dev daemon and an isolated dev VS Code built from the right branch (or main), never
   touching production;
2. pulls up what the test needs: the view, the settings, a scratch repository, fixture agents;
3. walks the owner through the steps one at a time, recording each answer or observation into the
   gate's evidence;
4. cleans up at the end.

**Data.** Each gate's owner checks live in `docs/owner-checks/<name>.json`: the gate and criteria,
the ref to build (a branch or `main`), what to prepare (settings, a scratch repository, fixture
agents, a VS Code command to open the right view), and the steps (what to do, what to watch for,
what to record, and the criterion each serves). Voice Mode's checks
([voice-mode.md](voice-mode.md#the-owners-checks), steps 1 to 8) are the first.

**Runner.** `scripts/dev test <name>` runs one. An agent mediates the conversation, so the runner
works one step per call: `--start` builds and prepares everything and prints step 1; `--record
"<what the owner said or saw>"` records it and prints the next step; `--skip "<why>"` records a
skipped step; `--status` repeats where the test is; `--finish` writes the evidence (Markdown and
JSON under `docs/verification/evidence/owner-checks/<name>/<date>/`) and cleans the dev daemon up.
In a terminal (a TTY) `scripts/dev test <name>` walks the owner through the same steps by itself.
`scripts/dev test --list` names every check. `AGENTS.md` tells agents to use it whenever the owner
asks for an owner check.

## Stage 4 — deploy (AC-214)

`scripts/deploy` is the one path from dev to production. It is run by the owner, or by an agent
only when the owner asked it to in that conversation; it asks before it changes anything
(`--yes` skips the question).

1. **Build from `main`:** fetch `origin/main` into a clean temporary worktree (never the owner's
   checkout), install the pinned packaging tools there and run `node extension/scripts/package.js`:
   the VSIX with the release daemon and the notifier, stamped with the commit.
2. **Install the extension** into the owner's VS Code (`code --install-extension <vsix> --force`)
   and register the notifier with LaunchServices.
3. **Restart the daemon only when no runs are active** (AGENTS.md): it asks the daemon for its
   active runs; with some active it waits (checking every 30 s, up to `--wait` minutes) or, with
   `--no-wait`, stops and says how many are active and how to deploy later. With none it stops the
   old daemon (`daemon.shutdown`) and starts the new one once. Open VS Code windows reconnect; a
   reload picks up the new extension.
   **An agent deploying from inside production** (its last step, in the owner's loop) is not
   held back by its own run. Overseer gives every harness process `OVERSEER_RUN_ID` and
   `OVERSEER_RUN_TOKEN` (a token only that process holds, kept in its private `launch.json`);
   the deploy passes them back, and the production daemon leaves that run (and its native
   children) out of the count when the token matches. The deploy then stages the build in the
   home and ends at once; the daemon starts the staged install itself (`daemon.deploy.after_turn`)
   on the run's typed `status` event when its turn ends, once no other run is active (up to
   `--wait` minutes for those). The run's conversation stays in the store, so its next turn
   resumes the same harness session on the new build. Every other run still holds a deploy back.
4. **Keep data and logins:** it never writes the data folder except its own `deploys/` record, and
   never touches harness logins or the keychain.
5. **Record and roll back:** `deploys/history.json` in production's data folder lists each
   deploy (commit, time, VSIX kept under `deploys/`); `scripts/deploy --rollback` reinstalls the
   previous one the same way; `scripts/deploy --status` shows what is deployed.

Tests deploy onto a temporary "production" (`HOME`, VS Code profile and extensions folder all
temporary), never the owner's.

## Agents developing Overseer

An agent asked to "build Overseer and try it" reads `AGENTS.md`, finds *Running a dev Overseer*,
and runs:

```
scripts/dev up --name <short-name> --repo <its worktree>
scripts/dev ctl --name <short-name> state
just dev                                          # when it needs the UI: its own Overseer Dev paired with its own dev daemon
scripts/dev clean --name <short-name>             # always, when done
```

It never touches production and never deploys unless the owner asked.

## Tests

- Stage 1: `daemon/tests/dev_instance.rs` (a dev daemon's refusals, beside a standard daemon
  under a temporary default home that keeps its pid, socket, state and data);
  `test/unit/production-guard.js` (a production extension with dev variables leaked in reaches
  the standard socket, refuses a marked binary and a daemon reporting an instance);
  `tui/src/locate.rs` and `tui/tests` (the same for the TUI).
- Stage 2: `test/dev/run.js` in `scripts/test-all` (two instances side by side through
  `scripts/dev` with a temporary `HOME` and dev root; `--help` complete; `--notifier` with a
  stand-in notifier; nothing left); `test/unit/notifier-click.js` (each notifier opens only its
  own app's scheme);
  `test/ui/scenario-dev-instance.js` (an isolated VS Code pointed at A shows A's agents, not B's).
  `test/unit/dev-app.js` (`just dev` in two worktrees: two pairs side by side, each its own app copy,
  bundle id, scheme, profile and extension; again in one brings it forward; quitting one stops only its
  daemon). UI scenarios themselves run in a hidden "Overseer Test" host (`scripts/standalone build
  --test-host`: LSUIElement, its own bundle id and scheme), never named or registered as Overseer Dev.
- Stage 3: `test/dev/guided.js` (every owner-check file is valid; a fixture check run through
  `--start`, `--record`, `--skip` and `--finish` writes its evidence and leaves nothing running).
- Stage 4: `test/deploy/run.js` (deploy onto a temporary production: waits for active runs,
  restarts once, data and logins intact, recorded, rolled back). `test/deploy/self-restart.js`
  (`OVERSEERD=<debug overseerd>`): an agent of a temporary production deploys as its last step;
  another active run still holds it back, its own run does not, and production restarts onto the
  build after the turn with the conversation intact.
