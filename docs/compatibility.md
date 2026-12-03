# Harness compatibility (macOS, this build)

What Overseer supports per harness, account path, version and capability — and how each
claim was established. "Live" means a real harness process with a real account; "mock"
means the real harness process driven by Overseer's deterministic mock model provider;
"fixture" means a recorded or synthetic transcript replayed through the adapter. Unknown is
never shown as zero or as supported. The same capability strings are shown in the UI
(**Overseer: Show Harness Capabilities** and each run's *Capabilities* section).

Verified on macOS 26.6.2 (arm64), VS Code 1.139.0. Evidence index: verification ledger (`docs/verification/README.md`).

| Harness (version) | Account path | Launch / output | Follow-up / resume | Interrupt | Permission requests | File activity | Native children | Usage / quota | Evidence level |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Codex** (`codex exec --json`) | — | ❌ removed: Codex runs only on its app server; a task, run or preference that names `codex` runs as `codex-app` | — | — | — | — | — | exec prints no typed failure kind | Earlier live single-account evidence (codex-live (`docs/verification/evidence/ui/codex-live`)) is history. |
| **Codex (app-server)** same binary, harness id `codex-app` | same ChatGPT login/profiles as Codex | ✅ one `codex app-server --listen unix://…` per account (`overseerd codex-host`, started with the account's first agent, stopped after its last); each agent is its own connection and thread (`overseerd codex-attach`; `initialize`, `thread/start`, `turn/start`) | ✅ `thread/resume` + `turn/start` | ✅ `turn/interrupt`, then SIGINT | ✅ **live**: command approval requests shown in the run panel; Allow/Deny/Interrupt verified; never auto-approved; unsupported server requests refused | ✅ `fileChange` items | ✅ **live** child + grandchild with `-c agents.max_depth=2` (child-thread items attributed to the child) | usage ✅ (`thread/tokenUsage/updated`), rate-limit/credit state ✅ (`account/rateLimits/updated`); failures by typed `codexErrorInfo` only | **Live** approvals (codex-approval-live (`docs/verification/evidence/ui/codex-approval-live`)); ≈17k tokens per tiny turn vs ≈100k with `exec`. |
| **Claude Code** 2.1.246 | claude.ai login via `claude auth login` per profile (`CLAUDE_CONFIG_DIR`) | ✅ `-p` stream-json | ✅ `--resume` | ✅ control_request interrupt → SIGINT | ✅ **live**: `--permission-prompt-tool stdio`, Allow/Deny in the run panel | ✅ Write/Edit inputs | ✅ **live** child + grandchild (Agent ids, `parent_tool_use_id`, `system/task_*`); background subagents keep the session open | usage ✅ (`result`); quota via error classes | **Live** (claude-live (`docs/verification/evidence/ui/claude-live`)), Max plan, haiku. |
| **OpenCode** 1.19.6 (checks recorded on 1.15.13) | none: local models only; Overseer offers no OpenCode sign-in and refuses a cloud provider's model (`openai/…`, `anthropic/…`, …) before launch; verified with a local mock provider configured in the profile | ✅ `run --format json` | ✅ `--session <id>` | ✅ SIGINT | unknown (`run` auto-rejects asks unless configured) | ✅ edit/write tool parts | ✅ children and grandchildren (task tool `metadata.sessionId` + session store `parent_id`), **live** with a local model | usage ✅ (step_finish tokens); quota not applicable (local models) | **Mock** model through the real OpenCode runtime (main (`docs/verification/evidence/ui/main`), protocol tests), plus local Ollama models: `qwen3-coder:30b` completed a write; `qwen2.5-coder:14b` emitted its tool call as text (log (`docs/verification/evidence/ac-14/opencode-ollama.log`)). No account authentication claimed. |
| **OpenCode (server)** 1.19.6 (one local turn that wrote a file; the other checks recorded on 1.15.13), harness id `opencode-serve` | none: local Ollama models only, in Overseer's own OpenCode profile (`local-ollama`), whose configuration enables the `ollama` provider and nothing else; the user's own OpenCode configuration is never read or written | ✅ `opencode serve` on a loopback port behind a password, through `overseerd opencode-bridge` (one process per turn) | ✅ the same session, continued by a new server; the turn's permission mode is set again | ✅ **live**: `POST /session/{id}/abort` (a 45 s command ended in under a second), then SIGINT | ✅ **live**: `permission.asked` events shown with the path and a diff; Allow once / Deny; never remembered; the `question` tool is denied | ✅ edit/write tool parts | ✅ `session.created` with a parent; the child's output on the same stream | usage ✅ (tokens per assistant message, cost 0, marked local); quota not applicable | **Live** with `qwen3-coder:30b` through Ollama 0.34.2 (AC-138, spike (`docs/verification/AC-139.md`)); protocol tests with a synthetic server. Every local run passes the memory guard first (AC-140). |
| **Antigravity** `agy` 1.5.21 | Google sign-in (`agy acp --login`); several accounts: this Mac's own, and added ones each in a home folder and keychain of their own; terms: [antigravity-terms](harnesses/antigravity-terms.md) | ✅ `-p` stream-json, one process per turn (recorded) | ✅ `--conversation` (recorded) | ✅ SIGINT (recorded) | ❌ headless `agy` cannot ask: it turns down what its mode does not allow. Accept edits (no commands) and Plan only; Auto also runs commands, in `agy`'s own sandbox, which is allowed to write the run's worktree and its repository's Git data (not hooks or configuration). From a worktree under `~/Library/Application Support`, where Overseer keeps them, a turn committed, and the sandbox stopped it adding a Git hook and reading the daemon's database (recorded). `agy` types no exit code, so a command that fails there reads as done, with the failure in its output | ✅ file writes it reports (recorded); review reads the filesystem | subagent ids it reports (doc-only) | ✅ tokens per model call; ❌ no typed usage limit, so its error is shown as it is | Recorded live (`fixtures/transcripts/antigravity`), replayed by `daemon/tests/antigravity_harness.rs` |
| **Generic executable** | none | ✅ argv (no shell), cwd = workspace, sanitized env | ✅ line to stdin | ✅ SIGINT | unknown | unknown — review refreshes from the filesystem; Follow shows a limitation note | unknown (shown as "Native children: unknown") | unknown | Protocol tests (AC-15). |
| **Gemini CLI** | Google sign-in (doc-only) | ❌ no adapter | — | — | — | — | subagents cannot nest (doc-only) | — | Not installed; documentation survey only (AC-01). Use the generic harness meanwhile. |
| **Devin** | `devin auth login` is Enterprise-only (doc-only) | ❌ skipped | — | — | — | — | — | — | Skipped per owner decision: no account-login path without API keys / personal access tokens (AC-01, AC-17). |

## Everyday parity (AC-60)

What people do in Claude Code or Codex directly, from Overseer's chat. "Live" means checked with a
real harness (Claude Code with the existing login and haiku; Codex gpt-5.6-luna on
ChatGPT A); see AC-60.

| Capability | Claude Code | Codex (exec) | Codex (app-server) | OpenCode | Generic |
| --- | --- | --- | --- | --- | --- |
| Model per turn | ✅ `--model` (live) | ✅ `-m` (live) | ✅ thread model | ✅ `-m` | — |
| Reasoning effort per turn | ✅ `--effort` low…max (live) | ✅ `-c model_reasoning_effort` minimal…xhigh (live) | unsupported (shown so) | unsupported (shown so) | — |
| Permission mode per turn | ✅ `--permission-mode` Ask first / Accept edits / Plan only / Auto (live) | ✅ sandbox Read only / Can edit (`-s`, or `sandbox_mode` on resume) (live) | approval policy at start | unsupported (shown so) | — |
| Attach or paste images | ✅ image blocks in the stream-json message | ✅ `-i <file>` | unsupported (shown so) | unsupported (shown so) | — |
| @-mention worktree files | ✅ named in the message; the agent reads them (live) | ✅ same (live) | ✅ same | ✅ same | ✅ same |
| Steer: queue a message | ✅ sent when the turn ends (Overseer) | ✅ | ✅ | ✅ | ✅ |
| Steer: stop and send (⌥Enter) | ✅ control_request interrupt, then resume (live) | ✅ SIGINT, then `exec resume` (live) | ✅ `turn/interrupt` | ✅ SIGINT, then `--session` | ✅ SIGINT |
| Continue after VS Code or the daemon restarts | ✅ `--resume <session>` (live) | ✅ `exec resume <thread>` (live) | ✅ `thread/resume` | ✅ `--session` | — (new process) |

**OpenCode (server), local models** (`opencode-serve`): model per turn ✅ (a local Ollama tag); permission mode per turn ✅ Plan only / Ask first / Accept edits / Auto, as rules that travel with the session (live); reasoning effort and images unsupported (shown so); @-mentions ✅; stop and send ✅ (abort, then the same session); continue after a restart ✅ (live).

Unsupported options are refused by the daemon with the reason, and the composer hides them for
that harness. Images are stored in the run's folder (mode 0600), at most 4 per message, 5 MB each.

## Voice Mode delivery (AC-167)

How a spoken request reaches an agent in each of the three deliveries. Voice Mode uses Gate S's
queue and redirect (AC-188), so the harness column is the same path the chat's steering uses.
"Fixture" means the daemon's Voice Mode tests (`daemon/tests/voice.rs`) with the Claude fixture;
"shared path" means the same daemon code, exercised for that harness by Gate S's tests and not
separately by Voice Mode's.

| Delivery | Claude Code | Codex (exec) | Codex (app-server) | OpenCode | OpenCode (server) | Generic |
| --- | --- | --- | --- | --- | --- | --- |
| **Add**: waits for the end of the running turn; several additions become one message in the order spoken | ✅ queued, then the next turn (fixture: `ac167_additions_wait_and_arrive_as_one_message_a_redirect_stops_the_turn`) | ✅ shared path | ✅ shared path | ✅ shared path | ✅ shared path | a line to its input at once (the program reads it when it can; fixture) |
| **Redirect**: the turn stops and the next starts with the message | ✅ control_request interrupt, then the queued message (fixture, same test) | ✅ SIGINT, then `exec resume` (shared path) | ✅ `turn/interrupt` (shared path) | ✅ SIGINT, then `--session` (shared path) | ✅ abort, then the prompt (shared path) | SIGINT; the message waits for the end of the turn |
| **Stop**: at once, no message and no settle window | ✅ within 1 s (fixture: `ac167_stop_by_voice_interrupts_within_a_second`) | ✅ SIGINT (shared path) | ✅ `turn/interrupt` (shared path) | ✅ SIGINT (shared path) | ✅ abort (shared path) | ✅ SIGINT (fixture: built-in phrases) |

An idle or waiting agent gets its message at once. The owner's setting (`voice.delivery`) can force
*always add* or *always redirect* (fixture: `ac167_ac168_delivery_setting_and_new_agent_limits`).

## Environment and account rules enforced by the daemon

- Harness processes get an allow-listed environment (HOME, USER, PATH, locale, TMPDIR, XDG
  dirs). `*_API_KEY`, `ANTHROPIC_*`, `OPENAI_*`, `CLAUDE_CODE_OAUTH_TOKEN` and `*_ACCESS_TOKEN`
  are never forwarded and a profile cannot set them (`daemon/src/adapters.rs`, tests
  `base_env_drops_keys`, `forbidden_keys`).
- Profile status reports API-key logins as *not signed in* for Overseer's purposes.
- Overseer never logs out the existing (system) login; isolated profiles live under
  `~/Library/Application Support/Overseer/profiles/<id>` (0700).
- Observed on this machine: the shared `~/.codex/auth.json` (also used by the ChatGPT
  desktop app) switched between two different ChatGPT accounts during the session. Use
  isolated profiles when the account must not change underneath a run.

## Platform

Designed for macOS and Linux (platform paths in `daemon/src/paths.rs`, peer credentials
via `getpeereid`/`SO_PEERCRED` in `daemon/src/shim.rs`); only macOS is verified. Linux is
AC-41 and unverified.
