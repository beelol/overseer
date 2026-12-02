# Shared code after VS Code: what moves where

Status: plan. Owner request: with the VS Code extension deprecated (PR #578), code that is
not tied to VS Code and that more than one surface uses moves to a shared place, and code that only
existed for the VS Code extension host is listed for removal later.

Surfaces today:

- **Standalone app** (`standalone/`, Overseer.app on VSCodium). It still runs the extension in
  `extension/`, so the `vscode` API itself is not "VS Code-only": the extension host *is* the
  standalone app's host. What is VS Code-only is the code that runs only when the extension is
  *not* in the standalone app.
- **Phone** (`phone/`): React Native app, view models in `phone/model` (pure TypeScript), `phone/core`.
- **TUI** (`tui/`, crate `overseer-tui`): its own Rust client of the daemon.
- **Daemon** (`daemon/`, crate `overseerd`), which shares primitives with `agent-link-core`
  (beelol/agent-engine, a git dependency).

## 1. Inventory

### 1.1 `extension/src` (extension host)

Host-agnostic already (no `require('vscode')`, run in plain Node by `test/unit`):

| Module | What it is | Used by |
| --- | --- | --- |
| `daemon-client.js` | protocol client (socket, reconnect, cursor) | extension only; phone has its own transport, TUI its own Rust client |
| `line-diff.js` | Myers line diff for the agent head | extension |
| `layout.js`, `focus-hold.js`, `on-screen.js` | layout and focus decisions | extension |
| `phone-text.js`, `mods-text.js` | words for phone access and Mods | extension; phone tests read `phone-text.js` `ago` by source text |
| `harness-sessions.js`, `model-discovery.js`, `swarm-controls.js`, `auto-usage.js`* , `drafts.js`, `features.js`, `client-preferences.js`, `settings-writes.js`, `applied-mods.js`, `permission-toasts.js`, `update-action.js`, `workspace-trust.js`, `dev-reload.js`, `standalone.js`, `agent-surface-panel.js` | host logic without the API | extension |
| `account-usage.js`, `overseer-account.js` | account display | extension (**account area: frozen**, see section 4) |

(*`auto-usage.js` requires `vscode` once for a picker; its data shaping is host-agnostic.)

Tied to the `vscode` API but holding pure parts that other surfaces copy:

| Module | Pure part | Who copies or loads it |
| --- | --- | --- |
| `review.js` | `STATUS` table, `statusLetter`, the comparison picker's items | `phone/model/test/review.test.ts` slices them out by source text; `phone/model/src/review.ts` ports them |
| `views.js` | `STATUS_TEXT`, `STATUS_BADGE`, `LOGO_FOR_HARNESS`, `ago`, account names | phone `text.ts`, `agents.ts` (ports), phone tests by source text; TUI `words.rs` (port) — **holds the Accounts view: frozen** |
| `extension.js` | `attention()` (Needs you list: rollup plus Continuity) | `phone/model/test/helpers/sidebar.ts` evaluates it from source text |
| `task-launcher.js` | `titleFor` | phone `screens/new/form.ts` (port) |
| `pull-request.js`, `run-feed.js` | sentences, `runMessage` shape | phone `screens/review/words.ts`, phone tests (ports) |
| `webview-html.js` | `SHARED_JS`/`CHAT_JS` lists | phone `test/helpers/vscode.ts` reads the lists by source text |

Everything else in `extension/src` (`arrangement.js`, `command-center.js`, `standalone-*.js`,
`agent-head.js`, `merge-dialog.js`, `output-panel.js`, …) is host code for the standalone app's
windows and stays where it is.

### 1.2 `extension/media` (webview scripts)

None of them require `vscode`. Most are plain browser scripts that set globals and are concatenated
into the webview page (`webview-html.js`). These already export with `module.exports` too, so Node
and the phone tests can `require` them: `plain-words.js`, `rollup.js`, `continuity-text.js`,
`goal-text.js`, `landing-text.js`, `workspace-choice.js`, `agent-grid-state.js`, `agent-activity.js`,
`voice-mark.js`.

Script-only (globals, no export), but with pure parts other surfaces port: `ui.js` (status words),
`conversation.js` (`describe`, `ERROR_TITLES`, `FROM_PHONE`), `markdown.js`, `prompt-tools.js`
(`OPTIONS`), `composer.js` (`MODELS`), `chat.js`, `continuity.js`.

### 1.3 `extension/branch-diff`, `extension/design`

- `branch-diff/review/hide-accepted.js`: `hunkHash`, `hunkKey` and the Hide accepted baseline; a
  CommonJS module already. The daemon (`daemon/src/review.rs` `hunk_key`) and the phone
  (`phone/model/src/review.ts`) port `hunkKey`; the phone test slices `hunkHash` out by source text.
- `branch-diff/review/browser.js`: the review page (Monaco). The phone test evaluates its tree
  functions (`renderTree` and helpers) out of the source text in jsdom.
- `design/tokens.js`, `design/build-themes.js`: the design tokens. `phone/app.config.ts` imports
  `../extension/design/tokens.js`; `phone/scripts/gen-tokens.mjs` and `gen-icons.mjs` read
  `extension/design`, `extension/media/tokens.css`, `extension/media/logos`, the codicons.

### 1.4 What the phone does with the extension

The phone ships its own TypeScript ports (`phone/model/src/plain.ts`, `describe.ts`, `markdown.ts`,
`text.ts`, `agents.ts`, `review.ts`) and its tests prove parity against the extension's real files.
That design is right (Metro bundles only `phone/`, and the model must stay pure TS); the fragile
part is *how* the tests reach the extension: `helpers/source.ts` cuts functions and constants out of
source text (`functionSource`, `constant`, `list`, `argument`) and runs them with `new Function`.
A rename, a reformat or a moved helper breaks them, and a function that calls a helper outside the
slice has to be listed by hand (`review.test.ts` lists nine names for `renderTree`).

### 1.5 Rust

- `tui/` has no dependency on `overseerd` or `agent-link-core`. It speaks the same protocol with its
  own client (`tui/src/client.rs`) and its own types (`tui/src/model.rs`), and it shells out to
  `overseerd socket-path` so socket rules stay in one place (good).
- Real duplication between daemon and TUI:
  - the dev-instance marker (AC-212): `DEV_MARKER` and reading `overseer-dev-instance` next to a
    binary, in `daemon/src/paths.rs` (`marker_instance`) and `tui/src/locate.rs` (`dev_marker`). The
    two read the same file with slightly different empty-file handling (the TUI says `"dev"`).
  - the leaky instance variables (`OVERSEER_HOME`, `OVERSEER_SOCKET`, `OVERSEER_INSTANCE`) the TUI
    drops in production; the daemon reads the same names.
- Look-alikes that are **not** duplicates (different words on purpose, keep them apart):
  `harness_name` in `daemon/src/handoff.rs`, `rewind.rs` ("the agent" vs "The agent"),
  `harness_sessions.rs` (Claude Code or Codex only), `gateway/push.rs` ("Claude", "Agent") and
  `tui/src/words.rs` `harness` ("Local model", "Program"); the several `plain` functions in
  `daemon/src/voice` and `overseer/` normalise heard words, not display text.
- Cross-language ports (cannot share code, can share a fixture): `tui/src/words.rs` `plain` and
  `daemon/src/review.rs` `hunk_key` port `plain-words.js` and `hunkKey`; the daemon already checks
  `hunk_key` against values computed in Node.
- `agent-link-core` holds generic primitives (noise, base32, net checks). Overseer-specific rules
  (dev instances, Overseer's words) do not belong there; they go in a small workspace crate.

## 2. Where shared code goes

- **JS used by the extension host and by phone tests**: `extension/src/shared/`, plain CommonJS,
  no `vscode`, no DOM, no Node built-ins (`test/unit/shared-modules.js` checks this). It stays under
  `extension/src/` because `.vscodeignore` ships `src/**` into the standalone app's VSIX; moving it
  to the repository root waits until packaging copies an outside folder (step 9).
- **JS used by webviews**: stays in `extension/media/` (the only folder a webview may load). Scripts
  that must stay browser globals use the dual pattern `plain-words.js` already uses
  (`window.X = …; if (typeof module === 'object') module.exports = …`).
- **Phone tests** `require` those modules (`createRequire`) instead of slicing source text.
  `helpers/source.ts` is kept only for what cannot be a module yet (the Monaco page's tree), and
  shrinks with each move.
- **Rust shared by daemon and TUI**: a new workspace crate `crates/overseer-shared` (no async, no
  SQLite; std only), starting with the dev-instance marker.
- **Design tokens** stay in `extension/design/` until step 9; the phone already generates from them.

## 3. Moves, in order

Each move lands as its own pull request (this plan itself went straight to `main`). A move keeps
behaviour identical and is merged after its focused tests pass on a throwaway merge of current main.

| # | Move | Tests |
| --- | --- | --- |
| 1 | `review.js` `STATUS` and `statusLetter` to `extension/src/shared/review-status.js`; `review.js` requires it; `phone/model/test/review.test.ts` requires it and `branch-diff/review/hide-accepted.js` as modules (no more `functionSource` for them) | `node test/unit/*` that load `review.js`; `node test/unit/package-contents` style check by `node extension/scripts/package.js`; phone `model` vitest `review.test.ts`, `npm run typecheck`; standalone `test/ui/scenario-review-files.js` |
| 2 | `attention()` out of `extension.js` into `media/rollup.js` as `Rollup.attention(state, waiting)`; extension calls it; `phone/model/test/helpers/sidebar.ts` calls the module | `node test/unit/agent-grid-rollup.js` and the rollup tests; phone model vitest (agents and sidebar parity) |
| 3 | `crates/overseer-shared` with `DEV_MARKER` and `read_marker(binary)`; `daemon/src/paths.rs` and `tui/src/locate.rs` call it, each keeping its own empty-file rule | `cargo test -p overseer-shared -p overseer-tui -p overseerd` |
| 4 | Phone parity tests `require` the extension files that are modules already (`media/continuity-text.js` `STATES`, `src/phone-text.js` `ago`) through one helper, `repoModule`, instead of slicing them. (`webview-html.js` keeps its `SHARED_JS`/`CHAT_JS` lists: six test harnesses copy or `vm`-run that file on its own, so splitting it would break them for no gain.) | phone model suite and `npm run check` |
| 5 | `task-launcher.js` `titleFor`, `pull-request.js` and `run-feed.js` sentences to `extension/src/shared/` modules, with new phone parity tests against them (the phone's copies in `screens/new` and `screens/review/words.ts` have no parity test today) | relevant `test/unit`; phone `npm run check` and model suite |
| 6 | The conversation renderer split: its DOM-free tables and input reading (`ERROR_TITLES`, `FROM_PHONE`, `LIMIT`, `QUIET`, `SPAWN_TOOLS`, `CARD_ICON`, `parseInput`, `lines`, `host`) to `media/conversation-text.js` (UMD, like `continuity-text.js`), loaded before `conversation.js` in `CHAT_JS` and in every harness's script list; phone `text.ts` and `text.test.ts` read it as a module | the chat units, `node test/unit/webview-scripts.js`, phone model suite and `npm run check`, standalone `scenario-conversation` and `scenario-main` |
| 7 | *After `feature/account-groups` merges:* `views.js` `STATUS_TEXT`, `STATUS_BADGE`, `LOGO_FOR_HARNESS`, `ago` and the account names to `extension/src/shared/agent-words.js`; phone tests and the agents parity test require it | views units; phone model suite |
| 8 | *After account groups:* protocol types for Rust: generate the TUI's request/response shapes from `protocol/protocol.json` into `overseer-shared` (the phone already generates `protocol.generated.ts`), so the TUI's `model.rs` stops hand-copying them | `cargo test -p overseer-tui`; protocol check scripts |
| 9 | Packaging copies a root `shared/` folder into the app; `extension/src/shared` and `extension/design` move to the root (`shared/js`, `shared/design`); phone imports follow | `node extension/scripts/package.js` contents check; standalone build; phone `npm run check`, `npm run tokens` |
| 10 | A shared fixture table for the cross-language ports (`plain` words, `hunkKey`): one JSON under `fixtures/`, read by the JS tests, `tui` and `daemon` tests | the three suites |

Done: move 1 (#599), move 2 (#600), move 3 (#602), move 4 (#605), move 5 (#607), move 6 (the
conversation-text split). Left: 7 and 8 (after account groups, PR #603), 9 and 10.

## 4. Frozen until `feature/account-groups` merges

Do not move: the daemon's profiles, account booking, launch paths (`accounts.rs`,
`account_booking.rs`, `account_selection.rs`, `handoff.rs`, `daemon.rs`, `server.rs`, `store.rs`,
`overseer/session.rs`), `extension/src/views.js` (Accounts view), `account-usage.js`,
`overseer-account.js`, `media/automatic-accounts.js`, `phone/src/screens/AccountsScreen.tsx`,
`phone/src/screens/accounts/`, and the account methods in `protocol/protocol.json`.

## 5. VS Code-only code, removed

Done: `vscode-chat.js` and `overseer.hideVsCodeChat` (#610); the extension starts only
in the Overseer app, and with that the deprecation notice, `isProductionInstall`, the Overseer
window's takeover and `extension.js`'s branches without the standalone chrome, windows or slots
(#611); `scripts/deploy --vscode` (#612); `scripts/dev code`, the `VSCODE ONLY` scenarios and their
marker, and `test/local/owner-session.js` (#613).

Then: Close the Overseer Layout and `overseer.layout.offerOnStartup` (#617); the
notifier's `--simulate-click` takes `--app` (#619); `retireFocusMode` (#620: it only restored
VS Code-era Focus Mode state, which the standalone app's profile never holds); the Voice Mode
owner check runs in Overseer Dev (#621); AC-209, AC-249 and AC-258 name the standalone app's
equivalents (on main, d41a30931).

Last: New Agent's full form opens only as the standalone app's window (#624); links
open the Overseer app by default, VS Code's saved schemes map to it, and the notifier no longer
opens `vscode:` (#625); the deploy summary no longer names VS Code (#623). No VS Code-only code is
left on the list. Moves 7 and 8 wait for account groups (#603).

## 6. How a move is checked

- `cargo test -p <crate>` for each crate touched (never `cargo fmt` the daemon package; format only
  new files).
- The `node test/unit/*.js` that load the moved code.
- Standalone `test/ui` scenarios that show it, never LIVE ones (one isolated hidden standalone build
  from the PR's VSIX, cleaned up after).
- `npm run check` and the `phone/model` suite when phone imports change.
- Before merging: main merged into a throwaway copy, the same tests again, then a merge commit.
