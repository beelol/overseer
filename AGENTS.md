# Working on Overseer

Rules for anyone changing this repository, people and coding agents alike (Claude Code reads them through `CLAUDE.md`). How to send a change is in [CONTRIBUTING.md](CONTRIBUTING.md); how to build, run and test is in the [README](README.md#development).

## The product is the standalone app
- Overseer is the standalone Mac app (`standalone/`, with the extension code as that app runs it), the daemon, the terminal app and the phone app. The extension installed in VS Code is deprecated: don't build, fix or test anything for it. Where a criterion still says VS Code, read it as the standalone app.

## Keep the repository safe to publish
- No personal or device-specific information in code, tests, docs, pictures or logs: no home paths, host names, emails, account, team or device ids, or names of private projects. Fixtures use synthetic values (`samuel@work.example`, `/Users/example`).
- No secrets, even expired ones. Every download and dependency is pinned and checked by fingerprint.
- Every shipped dependency and file has an allowed licence: `scripts/release/licenses check` passes ([how it works](docs/release/licenses.md)).

## Evidence in every pull request
- Include an Evidence section in the PR body. For each change, identify the tested revision, how to reproduce it, what you expected and what you observed. For documentation or rules, show how you checked the resulting instructions. List automated checks and outcomes separately. State failures, skipped checks and remaining gaps. Refresh evidence when the change affects the result. Keep the PR in draft until it has evidence.
- Use synthetic data and a clean test profile. Include a sanitized screenshot for a visible change. If you cannot share a result safely, describe the gap and reproduce it safely before requesting review.
- Treat the title, body, comments, logs, links and attachments as public. Never post personal data, real conversations, credentials, account or device identifiers, private project details, local paths, local URLs or private links. Use only publicly accessible links without access tokens. Prefer a short, self-contained observation over raw logs.
- Before posting, inspect the rendered text, link destinations and every screenshot or recording, including background windows and notifications. Remove identifying filenames and metadata. Check the published PR again after every update.

## No backward compatibility yet
- Overseer has had no stable release. Between its own pieces (daemon, app, terminal app, phone) keep the current version and a clear refusal of any other; don't add migrations, legacy readers or shims. Data an installed copy already wrote must keep opening with nothing lost (`daemon/tests/owner_data_baseline.rs`), and compatibility with other tools (Codex, Claude Code, OpenCode, VSCodium, macOS, Git) stays.

## One system per concept
- Everything an agent tells the user is a Notice (`extension/media/notice-model.js`): one model, one renderer, one list. Chat cards, Overseer's chat, Mac banners, the side bar and the phone read from it; never add a separate toast, banner or card path, and never use a VSCodium notification for it.
- Whether a notice reaches Overseer's chat is one per-kind table; a notice that bubbles keeps its actions, and answering it anywhere answers it everywhere.
- Moving an existing feature onto a shared system changes only what is underneath: it must look and read exactly as before unless the change is meant to be visual. Prove it with before/after screenshots.
- Before adding a feature, find the system that already owns that concept and extend it. If two systems do the same job, merge them rather than adding a third.

## Mods
- Mods live only in their own repositories; this one holds only pins. `daemon/src/mods/catalog.json` holds each mod's repository, tag, commit, fingerprint and each file's path, size and hash: no `mod.toml` text, rule text, scripts, assets or copies of upstream files, here or under `fixtures/`. Tests build synthetic mods written from scratch. `node test/unit/no-mod-content.js` enforces this.

## Criteria
- Criteria live in `docs/overseer-rfc.md` (AC-NN, each with a **Verify** clause). A criterion is verified only when its Verify clause is fully covered; otherwise say what is missing. The records behind each one are kept by the maintainers outside this repository.

## Brand
- One Overseer mark everywhere: see [docs/design/brand.md](docs/design/brand.md) and the files in `docs/design/brand/`. Themes are Overseer Dark, Overseer Light and the bold "Overseer" theme. Colours come from the design tokens (`extension/design/tokens.js`), never hard-coded.

## Running Overseer while you work on it
- Use a dev instance, never the installed app: `just dev` opens the checkout's own "Overseer Dev" with its own daemon, and `scripts/dev up --name NAME --repo PATH` starts a daemon without the app. Each is isolated from the installed Overseer and from the others. `scripts/dev --help` lists every command; the design is in [docs/rfcs/dev-instance.md](docs/rfcs/dev-instance.md).
- Never touch the installed Overseer's data, logins or running agents, and never sign anything out.
- Never run `scripts/deploy` unless the owner asked for it in that conversation: it replaces the installed Overseer with a build of main.
- Some checks need a person's eyes or ears. When the owner asks for an owner check, run it with `scripts/dev test <check>` (`scripts/dev test --list` names them): it starts a dev instance, gives one step at a time and records what they say.
- Clean up: `scripts/dev clean --name NAME` (or `--all`). Leave no test windows, daemons or runs going.

## Code structure
- Every code change follows [docs/engineering.md](docs/engineering.md): crate and file layout, readable functions, reuse, errors, comments and tests.

## Tests
- Run what covers your change: `cargo test --workspace` (Rust), `node test/unit/run.js` (the app's code), and the UI scenario for a visible change. `scripts/test-all` runs everything; `--only=a,b` picks scenarios and `--no-ui` skips them. In a fresh checkout run `scripts/fetch-test-pnpm` once first.
- UI scenarios run in a hidden build of the standalone app, "Overseer Test", made from a test VSIX (`node extension/scripts/package.js --test-hooks`); a release build ignores every `OVERSEER_TEST_*` hook. Full runs take a machine-wide lock: one at a time, and don't work around it.
- Fixtures match what the real tools print, recorded or read from their source, never invented. A flaky test is fixed or deleted.
- Scenarios marked LIVE use real accounts and spend real usage. They never run by default; use only accounts you are allowed to spend, the cheapest capable model, and one attempt per step.

## Names
- **Agent view** (one agent: Chat, Code, Diffs, Audit), **Agent grid** and **Overseer chat**. In the main window they sit left to right in that order, with Overseer chat always on the right. In code the Agent view is `agentView` / `agent-view`.

## Where the designs are
- Agent view and grid: `docs/rfcs/agent-surfaces.md`; the standalone app: `docs/rfcs/standalone-vscodium.md`; the rest of the interface: `docs/rfcs/orchestrator-ui.md`
- Overseer itself: `docs/rfcs/orchestrator.md`; Auto: `docs/rfcs/auto-mode.md` (it owns the one account booking, `daemon/src/account_booking.rs`); Swarm: `docs/rfcs/swarm-mode.md`
- Continuity: `docs/rfcs/offline-mode.md`; accounts: `docs/rfcs/account-groups.md`, `docs/rfcs/account-governance.md`; mods: `docs/rfcs/mods.md`, `docs/rfcs/mods-hooks.md`
- Phone: `docs/rfcs/phone-remote.md` and its wire format `docs/rfcs/phone-remote-protocol.md`; terminal app: `docs/rfcs/tui.md`; voice and sounds: `docs/rfcs/voice-mode.md`, `docs/rfcs/audio-mode.md`
