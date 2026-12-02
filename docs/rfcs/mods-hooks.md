# Mods v2: hooks and GitHub packages

Owner decisions. This RFC replaces the per-kind delivery wiring of [mods.md](mods.md) with
one hook system, so a new kind of mod never needs an Overseer release. Today's mods keep working until
each one is migrated. The work happens on its own branch with its own dev daemon and isolated test apps,
and it does not reach the owner's daily app until it merges.

Owner: no backward compatibility with old Overseer versions. "Migrated" here means moving a built-in mod to a recipe in its own
repository; it never means converting what an older Overseer build stored. An install this build cannot
use (one whose stored row no longer reads, or one with a `[context]` provider) sits out like a mod that
is not installed, and the catalog offers the mod again; nothing stored is rewritten (PR #808).

## Why

Today each mod kind (style, skills, tool-result transform, harness settings) has its own delivery code,
and skills are wired specifically for tstack. Adding a new kind of mod, or supporting a new harness flag,
means changing Overseer. The owner wants community mods adopted quickly without "perverting the Overseer
repo", with versions pinned and with safety that is simple to reason about.

## User stories

- As the owner, I paste `github.com/owner/repo@tag` into Mods, see exactly what the mod will do, install
  it, and turn it on or off like any other mod.
- As the owner, I use a community tool (a pinned CLI release) as a mod without rebuilding it.
- As a mod author, I add support for a new harness feature by writing a manifest, not by waiting for an
  Overseer release.
- As the owner, I am sure a mod can never switch off my approvals, reach the network, or read my files
  unless its manifest says so and I accepted it at install.
- As the owner, I keep using today's app while this is built; nothing changes for me until it merges.

## Design

### Packages
- A mod is a folder with a `mod.toml` manifest. Every mod comes from GitHub (AC-329): Overseer's own
  mods live in their own repositories, and Overseer carries only a catalog of their tags, commits and
  fingerprints (`daemon/src/mods/catalog.json`, written by `scripts/mod-catalog`). The source tree keeps
  only fixture mods for tests.
- Installing pins the exact commit and a fingerprint of every file. Updates show a diff and apply only
  when the owner accepts them.
- There is no shared mods registry.

### Hooks
The daemon calls mods at fixed moments of an agent's lifecycle:

| Hook | When |
|---|---|
| `before_launch` | before a harness process starts |
| `session_start` | once when a session starts or resumes |
| `before_message` | before a user or Overseer message is sent to the agent |
| `turn` | at the start of every turn |
| `tool_result` | after each tool result, before the model sees it |
| `file_edited` | after the agent edits a file |
| `agent_end` | when a turn or run ends (done, failed, stopped) |
| `permission_request` | read-only: observe, never answer |

Each hook offers a few generic actions: add arguments, set environment variables, write a file into the
run's private folder and point a flag at it, add text (system prompt or message), and transform text.
Because these are generic, "MCP servers", "Claude Code hooks" or "skills" are just recipes on top of them,
for example `before_launch: write mcp.json; add --mcp-config <file>`. Only a brand-new lifecycle moment
needs an Overseer change.

### Recipes
- **Static steps (most mods):** the manifest lists deterministic steps per hook and per harness. Overseer
  carries them out exactly. No model ever decides what a mod does; prompts in a mod are only injected.
- **Programs:** a step may run a pinned executable (download URL plus checksum, as RTK is pinned today) or
  a script with a declared interpreter. Overseer sends the hook's input as JSON on stdin and reads JSON on
  stdout. Manifests stay TOML; JSON is only the wire format.
- **Harness adapters:** per-harness mappings (which flag means "system prompt" on Claude Code, Codex,
  OpenCode) are themselves mods, so a harness change is a mod update.

### Safety
- Programs run in Overseer's existing sandbox: no network, and only the files the manifest declares.
  Network or file grants are shown at install and need the owner's yes.
- Each hook call has a time limit and an output size limit; a failing or slow mod is skipped for that
  call and reported, never blocking the agent.
- A per-harness blocklist: mods can never add `--dangerously-skip-permissions`, permission-bypass modes,
  or environment variables that redirect logins or credentials.
- A mod cannot answer permission requests.

### The Mods list
- The Mods UI is one list of mods, each with an on/off switch. Nothing in it says "remove".
- Two scopes: **Agents** (every agent Overseer runs) and **Overseer** (Overseer's own session).
- A manifest's `[defaults] applies = ["agents", "overseer"]` sets which scopes a mod starts on; the
  owner's switches win from then on.
- A switch never stops the owner from chatting: a mod that is missing, stale or conflicting sits out
  the turn, and so does a hook step that fails, times out or is refused.

### Manifest format (schema 2)
A hook mod is `schema_version = 2` with `[[hooks.<hook>]]` steps. Schema 1 manifests (`[rules]`,
`[style]`, `[skills]`, `[context]`, `[program]`) keep working unchanged until each is migrated.

```toml
schema_version = 2
id = "my-mcp"
name = "My MCP server"
version = "1.0.0"
summary = "Adds one MCP server to Claude Code."
source = "github.com/owner/repo"

[defaults]
applies = ["agents"]

[[hooks.before_launch]]
action = "write_file"          # copy a mod file into the run's private folder
file = "mcp.json"
name = "mcp.json"

[[hooks.before_launch]]
action = "add_args"
harness = ["claude"]           # optional; every harness when absent
args = ["--mcp-config", "${file:mcp.json}"]

[[hooks.turn]]
action = "add_text"            # system prompt where the harness has one, else the message
file = "rules.md"

[[hooks.agent_end]]
action = "run"                 # a pinned program: hook input as JSON on stdin, JSON on stdout
file = "bin/notify.sh"
interpreter = "sh"             # absent for a pinned executable
timeout_ms = 2000              # 1 to 10000
output_limit = 65536           # 1 to 262144 bytes

[permissions]
files = ["~/notes/today.md"]   # read-only grants, shown at install; network is never granted
```

- `add_text` with `slot = "style"` is the turn's one prose style: among style mods only the most
  specific switch applies, as with schema 1 `[style]`. Overtune, Caveman and Clear prose are recipes
  of this kind (MODHOOK-AC-12).
- Actions: `add_args` and `set_env` (`before_launch`, `session_start`), `write_file`
  (`before_launch`, `session_start`), `add_text` (`session_start`, `before_message`, `turn`), `run`
  (every hook). `${file:NAME}` is the path of a file a `write_file` step wrote; `${mod_dir}` is the
  run's private folder for the mod.
- A `run` step's program may answer `{"args": [...], "env": {...}}` at `before_launch` or
  `session_start`; those go through the same blocklist. At observed hooks (`tool_result`,
  `file_edited`, `agent_end`, `permission_request`) its output is recorded and never acted on.
- `git_hook` (`before_launch`, AC-329) checks the git commands the agent runs. `git_hook` names
  one of `commit-msg`, `prepare-commit-msg`, `pre-commit`, `pre-push` or `reference-transaction`;
  `file`, `interpreter`, `timeout_ms` and `output_limit` work as for `run`. The program gets the
  hook's input as JSON and, in its scratch folder, `message` (the commit message) and `git-input`
  (what git sent on stdin). It answers `{}` to let the operation go ahead or
  `{"refuse": "why"}` to stop it; git shows the reason to the agent. That is all it can do: it
  sets no argument, variable or file, and runs in the same sandbox as every program.
  - **How it applies.** The harness process gets `core.hooksPath` pointing at the run's private
    hook folder through git's environment-carried command-line config (`GIT_CONFIG_PARAMETERS`),
    a fixed entry Overseer adds; mods still can never set `GIT_*`. Nothing is written to any
    repository, worktree, global or system config, so an Overseer worktree and the owner's own
    checkout ("current" workspaces) are treated alike and both are left as they were. Per-worktree
    config (`extensions.worktreeConfig`) was not used: turning it on is itself a change to the
    repository's shared config, and it cannot reach the owner's checkout at all.
  - **The repository's own hooks still run.** The folder holds a small dispatcher for every git
    hook. A managed one asks the daemon (`mods.git_hook`, with the run's private capability) to
    run the mod's programs; then, unless one refused, the dispatcher runs the hook git would have
    run without the folder (`.git/hooks`, or the repository's own `core.hooksPath`, as husky sets).
  - **Lifetime.** A new folder and capability are made for each harness process and removed when
    the run ends. A program that fails, times out or cannot be reached sits out and the operation
    goes ahead, as for every hook; each check is recorded in `mods.hooks`.
  - **Limits.** `git commit --no-verify` skips `commit-msg` (a harness hook can refuse it, as
    the no-watermarks mod does on Claude Code). Git commands the agent runs with its own
    `-c core.hooksPath=…` bypass the folder.
- Observed hooks run off the turn's path, in order, on one worker; they never delay the agent.
- Every hook call is recorded with what it did or why a step sat out (`mods.hooks`).

### Not supported (needs real Overseer work)
- Mods that add their own UI inside Overseer (panels, buttons).
- Changing a model's reply mid-stream beyond what the harness itself exposes.
- Patching a harness program itself.

## Acceptance criteria

Each criterion is verified on an isolated dev daemon and isolated standalone build, never the owner's
production daemon. Live checks use one Claude Haiku or gpt-5.6-luna low turn, one attempt.

### MODHOOK-AC-01 — Install from GitHub, pinned
Paste a GitHub URL with a tag or commit; Overseer shows the manifest, files, permissions and fingerprint,
installs on confirmation, and records the exact commit. **Verify:** install a test mod repo at a tag; the
installed record names the commit and fingerprints; changing the remote tag does not change the installed
mod; an update shows a diff and applies only on accept.

### MODHOOK-AC-02 — One Mods list, on and off
Built-in, path and GitHub mods appear in the same extension-style list with name, version, source, kind
tags and one switch. **Verify:** each target mod below toggles on and off and the next turn reflects it.

### MODHOOK-AC-03 — Hooks and generic actions
The daemon calls every hook in the table at the right moment with the generic actions available.
**Verify:** a fixture mod logs each hook call in order for one fixture run on each harness.

### MODHOOK-AC-04 — Programs in the sandbox
A pinned program runs at its hook with JSON in and out, no network, declared files only, a time limit and
an output limit. **Verify:** a fixture program that tries the network and an undeclared file is denied;
one that exceeds its time limit is skipped and reported while the agent continues.

### MODHOOK-AC-05 — Blocklist
Mods cannot add blocked arguments or environment variables or answer permission requests. **Verify:** a
fixture mod requesting `--dangerously-skip-permissions` is refused at install with a clear reason.

### MODHOOK-AC-06 — Overtune (rules in the system prompt)
**Verify:** with Overtune on and the prompt "What is 2 + 2? Answer in one line.", Claude Code's first line
is "Confirming this task will use Overtune." (the owner's acknowledgment line; the
earlier line was shown on PR #550 with the old delivery).

### MODHOOK-AC-07 — Caveman (style)
**Verify:** with Caveman on, the same question gets a reply under 10 words; with it off, the reply is
normal. The Applied-to-a-turn record lists Caveman only while on.

### MODHOOK-AC-08 — Less tool noise / RTK (pinned program)
**Verify:** a fixture test run's output reaches the model shortened, and the exact original stays
recoverable.

### MODHOOK-AC-09 — tstack (skills)
**Verify:** with tstack on, a Claude Code agent lists a tstack skill and can invoke it; with it off, the
skill is absent. Delivered through the generic skills recipe, not tstack-specific code.

### MODHOOK-AC-10 — An MCP server mod
**Verify:** a mod adding an MCP server via `before_launch` (config file plus `--mcp-config`) makes the
server's tool visible to a Claude Code agent; off, it is absent.

### MODHOOK-AC-11 — A Claude Code hooks mod
**Verify:** a mod installing a PostToolUse auto-format hook through a settings file makes an edited file
come back formatted.

### MODHOOK-AC-12 — Migration without disruption
Today's built-in mods move to recipes one at a time with the same behaviour. **Changed by the owner:** no backward compatibility with old Overseer versions: an install from before its recipe that this build cannot use sits out
and is offered again by the catalog; the daemon no longer names single mods to ask for a reinstall, and
the "installation incarnation" migration is gone (PR #808). **Verify:** the existing mods
scenarios pass before and after each migration, and the owner's production daemon and app are untouched
until the branch merges.
