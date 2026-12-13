# Standalone parity with VS Code

> **VS Code is retired.** The standalone app is the only Overseer; the parity below was the road there and is now read as "the standalone app does it". Nobody builds, fixes, tests or verifies the VS Code version, and nothing launches VS Code: `scripts/deploy` never installs into it (its `--vscode` option is removed), `scripts/test-all` runs every UI scenario in a hidden isolated standalone build only, and a criterion that still names VS Code is met in the standalone app ([AGENTS.md](../../AGENTS.md), "Standalone only"). The extension code stays because the app runs it; VS Code-only paths in it are marked `DEPRECATED`.

Implement coherent slices, verify affected behavior, then run integrated release validation. There is no absolute ten-minute target.

These stable IDs preserve the original detailed contract and historical branch proofs. Its detailed edge cases remain required; the summaries below do not waive them. Historical AC02/12/14 were branch-qualified, not delivered as current main parity. Current boxes remain open until applicable evidence is reconciled and implementation is verified on main. Shared behavior follows [workspace-layout.md](workspace-layout.md), [agent-surfaces.md](agent-surfaces.md) and the existing main AC Verify clauses.

## Acceptance criteria

### STANDALONE-AC-01 — Reproducible build

Build the pinned upstream editor and exact Overseer payload with only the declared bootstrap/window patches and complete licenses. **Verify:** two clean builds match normalized bundle/executable hashes; report upstream/product commits, payload digest and every downstream file change, excluding documented signing metadata only.

### STANDALONE-AC-02 — Startup and workspace

Fresh/empty windows open Overseer: Agents above Accounts on the left (2:1), Agent inspection in the center, independent primary chat on the right. Valid saved editor/layout choices survive. **Verify:** packaged cold/warm/reload/new-window/restart journeys, narrow/wide in three themes; there is no Explorer, terminal or Git view to reveal (STANDALONE-AC-03). Retain AC48/72/73/79/264/305.

### STANDALONE-AC-03 — Editor and developer tools

**Changed by the owner:** VS Code views Overseer does not need are removed and cannot be opened. There is no Explorer, and the Overseer list is always on the left. The standalone app no longer exposes Code OSS's own workbench views or editor-group mechanics. The left side bar is always and only Overseer's agents list, with no activity bar and no titles. Explorer, Search, Source Control, Run and Debug, Extensions, Testing, Outline/Timeline, the panel views and the secondary side bar cannot be opened: their commands, shortcuts and palette entries show the agents list or do nothing. The main window keeps three fixed slots, left to right: the **Agent view** (the per-agent surface with Audit, Follow, Diffs and Chat), the **Agent grid**, and **Overseer chat**, always on the right (the agents list is the side bar). Split, move, join, maximize and new-window editor commands change nothing, and there is no Code OSS group dragging. The Agent view, the Agent grid and Overseer chat each pop out with their own Pop out button and come back with Send back. **Changed by the owner:** clicking Agent grid while it is popped out puts the grid back on the right. A popped-out piece's space is shared by the pieces left in main, in their order; Send back returns it to its own slot; clicking Agent grid anywhere while the grid is popped out focuses the grid's window and never moves it into main; with the grid in main it is always in the middle; opening anything never puts a piece in another piece's slot. Overseer's own editing of an Agent's files (Follow, Diffs, its editor), undo/redo, multicursor, editor keybindings and Workspace Trust remain. The integrated terminal stays only for Overseer's own account sign-in. The look is the app's built-in default, whatever data folder it opens with. **Verify:** in the packaged app with a brand-new data folder and no settings, ⇧⌘E, View: Show Explorer and the other view commands leave the agents list in place. Split, Move Editor into New Window and closing a piece's group leave the fixed slots unchanged. With each piece popped out and sent back, and Agent grid clicked while the grid is out, the main window's groups stay in the order Agent view | Agent grid | Overseer chat (`scenario-standalone-popout`). Edit, save and undo an Agent's file in Follow. Untrusted launch is refused. The palette may still list upstream command titles, because removing them would need an upstream source patch outside the patch budget; running one only shows Overseer. Earlier wording (tabs/splits, Git, tasks, debugger and language tooling retained) is superseded.

### STANDALONE-AC-04 — Shared daemon

Both clients use the same product code, protocol, daemon and account/run store. **Verify:** both packaged clients share one isolated standard daemon/database; launch from each, observe identical actors/events, deliver one follow-up once, close/reconnect either client and replay without gaps/duplicates. No standalone orchestration store.

### STANDALONE-AC-05 — Upstream maintenance

Keep the four named patchsets bounded (`first-paint-bootstrap`, `native-window-coordinator`, `overseer-first-surface` and `file-window-tabs`; the owner approved the third so Overseer's first surface can paint before the extension host, and the fourth so only the File window shows tabs, its one workbench edit allowed for that patchset alone); upstream/API drift prevents promotion with a useful diff. **Verify:** locally build current and next accepted pins; reject deliberate patch conflict and out-of-budget change before packaging; qualify successful startup. No GitHub Actions required.

### STANDALONE-AC-06 — Extension compatibility

Use Open VSX; disclose tested versions/licenses and unavailable proprietary features; permit warned local VSIX installation. **Verify:** audit packaged endpoints/licenses, activate one Open VSX and one permissive local extension, and visibly reject an incompatible fixture. No unapproved redistribution.

### STANDALONE-AC-07 — Brand and privacy

Use canonical Overseer identity/assets for app, profiles, URLs, About and notifications; retain legal notices and disable editor telemetry by default. **Verify:** bundle/endpoint audit and Finder/Dock/menu/About/notification/theme captures; record fresh-launch network destinations, including non-Chromium traffic.

**Network destinations.** These are the only internet destinations the app and its daemon may contact with shipped defaults; anything else in a destination record fails STANDALONE-AC-06/07:
- **Extension gallery** (Chromium only): `open-vsx.org`, its download host `openvsx.eclipsecontent.org`, and `raw.githubusercontent.com` for the extension-control (blocklist) file only.
- **Continuity reachability checks** (the daemon, `daemon/src/net.rs`, AC-83): small requests with no credentials and no payload, where any HTTP answer means reachable. A baseline, `https://www.google.com/generate_204` and `https://1.1.1.1/`, tells a DNS or routing failure from an outage. One check per provider, at the hosts its harness uses: `chatgpt.com` and `api.openai.com` for Codex, `api.anthropic.com` and `claude.ai` for Claude. They are on by default, and `overseer.continuity.probes` turns them all off.
- The system DNS resolver. Agents' own model traffic goes from the harnesses (Codex, Claude Code, OpenCode) to their providers and is the harnesses' own, not the app's.

### STANDALONE-AC-08 — Updates and rollback

Signed manifests bind exact app/upstream/payload digests. Updates wait for active runs, preserve state and retain a compatible prior app; invalid/interrupted updates leave it usable. **Changed by the owner:** no backward compatibility with old Overseer versions: the daemon has no schema migrations and opens only the schema the owner's build 3fa8912f0 writes, refusing any other before writing (PR #827), so an update never waits for a migration and a rollback to a prior app whose daemon cannot open that schema is refused, not converted; deploy rolls back only to builds with production's own home (PR #774). **Verify:** idle/busy update, bad signature/digest, interruption, launch failure and incompatible-schema rollback refused with the data left as it was; reconnect to unchanged history. Actual codesign/spctl/notary proof stays separately open if credentials are unavailable.

### STANDALONE-AC-09 — Coexistence and migration

Keep owner VS Code, default editor, credentials and daemon data untouched. Preview opt-in copied settings/keybindings/extensions; durable data removal needs separate explicit confirmation. **Verify:** instrumented before/after install/use/removal comparison; accept/partial/cancel import; independent copied internal links; destructive Cancel changes no bytes; original VS Code reopens the same state.

### STANDALONE-AC-10 — Integrated release and performance

Qualify the exact native payload against the current applicable assertions (VS Code-only assertions are retired, AC-304); reuse shared exact-source proof and retain native boundaries/cleanup. **Verify:** report artifacts/commits, complete scenario/assertion mappings, logs and cleanup; benchmark startup median/p95 and idle memory against same-pin stock editor, retaining the original 20% regression/explicit owner-exception rule. Full suite at integrated closeout, not per feature; no fixed minute target.

### STANDALONE-AC-11 — Windows and recovery

Detach primary chat, Grid and individual Agent workspaces independently. Preserve role/actor, files, dirty text, drafts, Follow/manual mode, splits, bounds/display and focus. Recover inaccessible windows without moving accessible ones. Reset gathers owned surfaces on the main screen; unsafe transfer leaves its window/buffer intact and names the blocker. **Verify:** all three roles plus two agents, unsaved edits, reload/restart, display removal/scale/reordering/hot-plug and 120×80 reachability; Reset leaves one main shell with state intact. Keyboard/accessibility, live multi-display and Mac-restart checks remain required, with unavailable physical checks explicit.

### STANDALONE-AC-12 — Isolated development app

Build a uniquely identified dev app with private daemon/profile/socket, empty harness homes and real bundled editor/extension. **Verify:** reject bad digest, unsafe paths, missing dev identity and production paths; actual packaged launch/edit/save/restart/home; unchanged production PID/settings and complete owned process/socket/profile/build cleanup. Never use production as a fixture.

### STANDALONE-AC-13 — Accounts and models

Show the same added accounts, actual harness model names and Default option. New turns use the selected account/model; removal follows AC107 fallback without broadening Auto/Continuity allowances. **Verify:** paired clients change defaults and inspect actual fixture launch identities, exclusions, explicit empty choice, no-account recovery and persistence; one authorized existing personal light-model turn. No login copying or changes.

### STANDALONE-AC-14 — Permission decisions

Allow once, supported session allowance and Deny behave identically; stale, duplicate, replayed or disconnected actions gain no extra authority. **Verify:** paired packaged edit requests exercise every control, double click, stale/replaced requests and reconnect; compare exact actor/request IDs, durable decisions and file outcomes. No paid provider needed.

### STANDALONE-AC-15 — Daily-use feature parity

Match current agent launch/full form, Auto, Continuity, Swarm, Mods, history, approvals and observation using shared code. Managed selection opens exact-actor Audit; Follow/Diffs/optional Chat and nine-per-page Grid never replace primary chat. Swarms use authoritative named folders/descendants. **Verify:** paired matrix covers both Auto/Continuity off, either on and both on; allowed-account persistence, quota/failure handoff and local eligibility; launch/queue/stop/resume, Swarm, installed Mods/telemetry, Audit/Follow/Diffs/edit/save/Chat, Grid paging/filter/sort/drafts, reconnect/refusal/error paths. Preserve each original feature Verify and unsupported-provider gap.

### STANDALONE-AC-16 — Matching visual evidence

The actual packaged standalone app shows the current workspace and states (VS Code is retired; the owner, 2026-11-23). **Verify:** inspect matched narrow/wide three-theme captures of fresh workspace, exact child Audit, Follow real edit, Diffs, optional Chat, nine-tile Grid, named Swarm, account/model and Auto/Continuity/Mods controls, pop-outs/restored/Reset. Bind source/payload/daemon versions, steps, failures and cleanup; screenshots alone do not prove interaction.

## Installed and dev builds

The recipe builds three distributions (`scripts/standalone build --distribution …`). Each has its own name, bundle id, application name and data folders, so none shares an editor profile with another.

| Distribution | App | Bundle id | Data (Application Support, home folder) | For |
| --- | --- | --- | --- | --- |
| `development` | Overseer Dev | `com.beelol.overseer.dev` | `overseer-dev-app`, `~/.overseer-dev-app` | Hot reload from the repo |
| `installed` | Overseer | `com.beelol.overseer.desktop` | `overseer-app`, `~/.overseer-app` | Daily use on this Mac |
| `release` | Overseer | `com.beelol.overseer.standalone` | `overseer-desktop`, `~/.overseer-desktop` | Signed updates (parked) |

- **Overseer Dev** is for working on Overseer. Run it from the live worktree with `--extensionDevelopmentPath=<live>/extension`, and the window reloads when the source changes. Its bundle id, URL scheme and data folders are its own (`com.beelol.overseer.dev`, `overseer-dev-app`), named like the installed app's. **Changed** (no backward compatibility with old Overseer versions): it no longer keeps the names from before its rename, so a rebuild starts with a fresh editor profile. The dev daemon's data and accounts are in its own folder and vault, so only editor settings and window positions start over.
- **Overseer** (installed) is for daily use. It runs the packaged extension from the VSIX, with no development path and no dev reload. It connects to the production daemon (shared connection by default) and offers no updates, because it has no update feed. It has the same built-in Overseer identity and defaults as the other distributions. It shares the `overseer-desktop` link scheme with the release app; the two are never installed together.
- Code OSS names an app's Application Support folder after the app's name, and "Overseer" is already the daemon's folder. Each build pins its own folder in `product.json` (`overseerUserDataName`), and the native coordinator passes it as `--user-data-dir` when the app is opened from Finder or the Dock.

On the owner's Mac, `scripts/deploy` rebuilds it from main after each deploy: with no runs active it asks an open Overseer to quit (never kills it), rebuilds it from the pinned VSCodium archive (`--app-archive`, else `$OVERSEER_VSCODIUM_ARCHIVE`, the deploy cache's `vscodium/` folder or `~/.cache/overseer-closeout/inputs`; never downloaded) and opens it again. By hand, quit Overseer, then run these in a checkout of current main:

```sh
node extension/scripts/package.js   # packages the VSIX and prints its path
scripts/standalone install --archive ~/.cache/overseer-closeout/inputs/VSCodium-darwin-arm64-1.143.17183.zip --vsix <that VSIX>
```

`install` assembles the app in `~/Library/Caches/standalone-overseer-installed` and copies it to `~/Applications/Overseer.app` (`--to` picks another path ending in `Overseer.app`). It replaces only an app that is an installed Overseer build and is not running. `--connection isolated` with `--distribution installed` builds a copy with a private daemon, which is only for testing.

## Workspace Trust and agents' folders

Owner: each folder is trusted automatically; if an agent still asks about trust, its question reaches the owner like any other. Overseer shows no trust card and never names the editor underneath. What follows is what the pinned VSCodium 1.143.17183 (`standalone/base.json`) does, read from its own files inside the built app (`Contents/Resources/app/`).

**What asks.** Only VSCodium's built-in Git. When Overseer's review opens an agent's repository (`extension/src/review.js` `repoFor`), Git's `openRepository` runs this before it opens anything (`extensions/git/dist/main.js`, the `[Model][openRepository]` function):

```js
p = f.commonPath ?? f.path;
if (!await K.workspace.requestResourceTrust({ message: K.l10n.t("You are opening a repository from a location that is not trusted. …"), uri: K.Uri.file(ar.dirname(p)) })) { …"Repository folder is not trusted"…; return }
```

`commonPath` is `git rev-parse --git-common-dir`. For a worktree Overseer made (`git worktree add`, `daemon/src/git.rs`) that is the `.git` of the repository the owner started the agent in, so the question is about **that repository's folder**, never about the worktree's folder under Overseer's data folder. The workbench answers from its Trusted Folders list and only asks when the folder (or a parent) is not on it (`out/vs/workbench/workbench.desktop.main.js`, `requestResourcesTrust` → `getUriTrustInfo`); a yes adds the folder to the list (`completeResourcesTrustRequest` → `setUrisTrust`). So VSCodium asks **once per repository**, and every worktree of that repository, made before or after, opens with no question: they share the trusted `.git`.

**What Overseer does.** Nothing of its own: no card, no toast, no wording, and it grants nothing. A repository the owner declines stays closed in the editor's Git, and opening that agent's review fails with "Could not open the Git repository at …" until the owner says yes.

**Why Overseer does not answer the first question itself.** VSCodium 1.143 has no way for an extension or a setting to trust one folder without asking:

- The extension API is the `workspaceTrust` proposal: `workspace.isResourceTrusted`, `workspace.requestResourceTrust`, `workspace.requestWorkspaceTrust` and `workspace.onDidChangeWorkspaceTrustedFolders` (`out/vs/workbench/api/node/extensionHostProcess.js`). They read or ask; none grants.
- The settings are `security.workspace.trust.enabled`, `.startupPrompt`, `.banner`, `.untrustedFiles` and `.emptyWindow`; the only launch flag is `--disable-workspace-trust`. None names a folder: they switch Workspace Trust off for the whole app, which STANDALONE-AC-03 keeps ("Workspace Trust remain… Untrusted launch is refused").
- The Trusted Folders list lives in the app's own storage (`content.trust.model.key`) and is written only by the workbench's own dialogs and its Workspace Trust editor. There is no command for it (the only trust commands are `workbench.trust.manage` and `workbench.trust.configure`). Writing it would take a change to VSCodium's workbench, which the patch budget (`standalone/overlay.json`: no upstream source patches) rules out.
- VSCodium's own agent host follows the same rule for the worktrees it makes: it trusts one without asking only when the project's folder is already trusted, and otherwise asks (`workbench.desktop.main.js`: "Workspace is not a managed worktree under the trusted parent", then `requestResourcesTrust`).

The folder VSCodium asks about is the owner's own repository, so its one question is VSCodium's normal behaviour for a folder of the owner's; a folder the owner opens by hand is likewise asked about and kept in Restricted Mode until trusted. `test/ui/scenario-agent-folder-trust.js` holds all of this with Workspace Trust on.

**A harness's own trust question.** None of the pinned harnesses sends one on its typed channel in the way Overseer runs it:

- Claude Code 2.1.311 runs as `-p --output-format stream-json --input-format stream-json … --permission-prompt-tool stdio` (`daemon/src/adapters.rs`). Print mode does not show its folder-trust dialog (AC-337's inventory, `docs/verification/AC-337.md`), and the requests it can send are `can_use_tool`, `elicitation`, `request_user_dialog` and machine requests (`fixtures/transcripts/ac274/current-request-inventory.json`): no trust request.
- Codex 0.165.0-alpha.1.2 runs as `app-server`. Its requests to the client are the approvals, `item/tool/requestUserInput`, `mcpServer/elicitation/request` and machine requests (the same inventory; `daemon/src/adapters/native_requests.rs` decodes exactly those). Trust in Codex is a setting (`projects.<path>.trust_level`) and a screen of its terminal UI; Overseer writes neither.
- OpenCode 1.15.13 (`opencode serve` behind `daemon/src/opencode_bridge.rs`) sends `permission.asked`; its question tool is denied. Its recorded events (`fixtures/transcripts/opencode-1.15.13-*.jsonl`) hold no trust event.
- Gemini (not pinned) refuses a privileged mode in a folder it does not trust as an error answer to Overseer's own `session/set_mode`; the bridge then runs the turn asking first and says so (`daemon/src/gemini_bridge.rs`, `docs/rfcs/gemini-harness.md`).

If a harness does ask as an approval or a question, it is a `permission` or `question` Notice like any other: a card in the agent's chat, and in Overseer's chat when Overseer started the task (`protocol/notice-bubbles.json`; `test/unit/notice-model.js` holds it for a question and an approval about trust). Nothing reads the request's words. A request kind Overseer does not know is declined and said in both chats (AC-337).

## Delivery and limits

Reuse the shared extension/daemon and mature editor. Finished product13b72de4 was integrated by PR448/450 asf761956f. The shared narrow-composer repair47f78f9b was then normally merged by PR451 as0aba05db. Verified mainab1c4ce1 has the same executable sources as the tested47payload and is deployed by the existing updater with matching installed/running identities. Later documentation is source-equivalent. Current owner-preview preparation (`docs/verification/standalone/current-owner47-preview/qualification.md`) retains the latest exact artifact and remaining trial limits.

Editor AC03 and shared-daemon AC04 are verified on integrated sources. Isolated-development AC12 (`docs/verification/standalone/current-shell47/qualification.md`) now passes its complete current lifecycle and original safety/owner/cleanup Verify. Current permission AC14 is reconciled in its complete same-package pair (`docs/verification/standalone/current-permissions47/qualification.md`). All remaining original Verify gaps stay open on the README board. Historical receipts retain their own source/artifact boundaries and do not imply a current complete release. The separate parallel release-runner candidate remains unqualified and unadopted in draft PR441. Implementation belongs in criterion-sized branches/PRs; criteria/evidence go to main.

macOS is current scope. Audio, new TUI parity, standalone Linux/Windows packaging and proprietary Microsoft services remain deferred. Actual signing/device/owner gaps stay open while independent work continues. No Actions, owner checkout/credential changes or interrupted owner runs; one heavy low-priority workload at a time.
