# Standalone implementation, in progress

Work branch: `codex/standalone-complete-parity`, based on verified main
`4784e055b4d4f34e2cb9a05efafd6f505cb5669d`. Shared desktop and native source was reconciled
from the retained product/layout candidate `3ef289c86a20fc26395c2454af67277ac346836f`.
That candidate and its generated bundle input remain untouched. No release-gate runner, producer,
Nextest configuration or GitHub jobs were imported. Gate PR441 is unqualified and unadopted.

Implementation must finish before verification. No tests, syntax checks, builds, app windows,
daemons, model calls or subagents have run for this branch. This matrix describes source,
not accepted criteria or evidence. Prior screenshots and receipts are historical inputs only.
The canonical standalone criteria remain on the separate standalone RFC workstream; the shared
workspace contract is AC305/306 on main. Parent owns main criteria and ledger updates.

| Criterion | Implemented source retained/current work | Remaining implementation or external dependency | Final verification obligation retained |
|---|---|---|---|
| AC01 reproducible build | `standalone/shell.js`, `overlay.json`, `release.js`; pinned archive/Code OSS, normalized inventory, three named seams. Recipe inputs now captured before work and asserted unchanged; dirty development input disclosed, dirty release refused. | Explicit VSIX payload provenance is separate from recipe HEAD. The canonical c4c31b22 receipt consumer is implemented; actual accepted reports must qualify payload source. No filename or daemon12 stamp substitutes for it. | Two actual clean builds, normalized member/executable equality, upstream delta and license inventory. |
| AC02 first stable surface | Shared `overseer-window`, `arrangement`, owned `primary-editor`, native bootstrap. Current fresh Agent/primary roles replace older one-pane defaults, restored owner layouts win. | Inspect startup/restore/native focus integration after source reconciliation; preserve owner Keep Explorer preference. | Fresh/warm/reload/new window/restart, three themes/narrow+wide, native editor/tools/state return. |
| AC03 real editor | Upstream editor/Git/tasks/debugger/language/Trust untouched; shared Agent inspection uses existing review editor. | No replacement editor or test-only runtime behavior. | Reuse older editor/Git/debug proof only after dependency review; qualify changed host integration. |
| AC04 shared daemon | `standaloneConnection`, daemon client preferences and UI host routing; shared mode uses authoritative existing daemon, isolated mode cannot discover personal accounts. | Reconnect and host lifecycle retained: one daemon client/model, persistent last editor URI scheme, per-connection focus/host removal; no login import. | Two real isolated clients, exact daemon PID/state and single-delivery event cursor replay. |
| AC05 upstream maintenance | Current pin, bounded native coordinator/bootstrap/first-surface source, four-patchset budget enforcement (`first-paint-bootstrap`, `native-window-coordinator`, `overseer-first-surface`, `file-window-tabs`) and full inventory. | Accepted next pin remains an explicit input, never fabricate/download one or add unrelated workbench patches. | Actual two accepted pins and deliberate drift refusal; reuse prior paired proof only when inputs match. |
| AC06 extension compatibility | Open VSX product configuration; local-VSIX source/license warning; exact artifact-bound tested inventory page; mature upstream extension host. | Inventory untested extensions honestly. | Real Open VSX/local permissive extension activation, incompatible refusal, endpoint/license audit. |
| AC07 brand/privacy | Canonical assets, independent app/URL/profile identity and upstream notice retention; telemetry off. Exact `overseer-primary` resource label now displays Overseer, preserving actual URI/state. | OS surfaces and traffic cannot be claimed from source. | Finder/Dock/menu/About/notification and themes, network recorder including non-Chromium traffic. |
| AC08 updates/rollback | Signed Ed25519 manifests, HTTPS/digest extraction, real deploy lease, exact profile routes, startup error handling, safe prior-app retention, compatible rollback. | Real Developer ID/notary/trusted feed inputs are external. Canonical full release qualification interface remains unadopted. | Real idle/busy update/reconnect/rollback, bad signature/digest/interruption/launch failure/schema refusal, Apple trust checks. |
| AC09 migration/removal | Previewed copied settings/keybindings/compatible extensions, now staged with internal symlinks rebased into an independent destination; separate guarded app removal and daemon-owned data preview/Cancel/confirmation; dirty worktrees and external credentials preserved. | No account/profile import bypass. | Actual dual-profile before/after data comparison, partial/Cancel/removal/reference reopen and destructive-data Cancel. |
| AC10 release/performance | Existing explicit benchmark retained; missing private environment/checked-process reader dependencies restored, actual launched HOME check added. Shared gate must be consumed once qualified, never rerun a duplicate whole suite. | Evidence-only consumer now loads the exact canonical c4c31b22 validation API; producer/runner are not copied.102 UI+10 browser/native obligations remain ineligible pending actual receipts/review; existing measured performance gap stays open. | Adopted canonical release artifact plus mapped native host obligations; same-pin median/p95 and idle memory within20% or explicit measured owner exception. |
| AC11 native windows | Current coordinator and StandaloneWindows: exact workspace roles, detach/rejoin, full-screen/maximized saved bounds, display repair, focus/ownership guarded Reset, named unsafe-transfer refusal, public native dirty-buffer transfer. | Saved accessible bounds now survive changed display metrics/scale; unreachable recovery no longer steals focus. Explicit Move/Reset focus remains intentional; no guard weakening. | Actual pop-outs, same owner/actor/tab/drafts/files/Follow/layout, restart, offscreen/virtual-display recovery/Reset, keyboard/accessibility and physical display/Mac restart gaps. |
| AC12 isolated shell | Development identity/profile/socket, empty private harness/account homes, real bundled extension and daemon. | No owner instance is a fixture. | Exact isolated packaged source/artifact and cleaned processes; prior proof is not current qualification. |
| AC13 usable accounts | Daemon-owned shared selection/account compatibility, Auto/Continuity exclusions and explicit Default-model override clearing without new conversation. | Existing owner account turn may require owner coordination; no login changes. | Paired synthetic shared-client synchronization and authorized existing personal account/light model step. |
| AC14 permission decisions | Existing real permission/card/decision pipeline reused; no separate standalone decision store. | No new permission API or special test authority. | Actual paired decision/replay/refusal/durable file outcomes at exact current dependencies. |

## Downstream patchsets (budget: exactly four, enforced by `release.js`)

| Patchset | Files in the app | What it does |
|---|---|---|
| `first-paint-bootstrap` | `overseer-native/early-activation.cjs`, `extensions/overseer-native-startup/*` | On a fresh empty first window, activates the unchanged real extension as soon as the extension host starts. |
| `native-window-coordinator` | `package.json` (`main`), `overseer-native/bootstrap.mjs`, `coordinator.mjs`, `geometry.cjs` | Overseer's own windows (StandaloneWindows roles), bounds, display recovery and Reset. Its chrome: the app menu keeps Overseer's own, editing, window and File window items (the rest is hidden as each menu is installed), and the status bar shows Overseer's own items. |
| `overseer-first-surface` | `overseer-native/first-surface.cjs`, `first-surface-tokens.cjs` (copied from `extension/design/tokens.js`), `first-surface-mark.png` (copied from `docs/design/brand/exports/overseer-logo-128.png`) | Owner approval (STANDALONE-AC-10 startup). On the same fresh first window and only in an Overseer theme, the main process adds home's empty composer (brand mark, "What's next?", composer) to the workbench document as plain DOM, below the workbench's menus, dialogs and notifications, the moment the document exists, so Overseer is on screen before the extension host starts. When the real home web view is ready and visible (and the side bar shows Overseer), it fades out over the token `motion.fast`; text typed into it moves to the real composer, focus moves only if the owner was typing there, and nothing is stored. It never opens or writes a workspace file. A reload, a restored profile, another theme or OS high contrast keep the ordinary startup; it leaves after 20 s if home never comes. The build refuses a pinned `workbench.html` whose policy no longer allows inline styles or `data:` images, or whose body is no longer empty. The coordinator's `browser-window-created` handler is its one hook. |
| `file-window-tabs` | `overseer-native/file-window-tabs.cjs`, and one anchored edit to `out/vs/workbench/workbench.desktop.main.js` (with its `product.json` checksum) | Owner approval (the fourth patchset, File window tabs). `workbench.editor.showTabs` stays `none` for the whole app; each auxiliary editor window watches a `data-overseer-tabs` attribute on its own document root and, while it is `multiple`, its editor part shows VSCodium's own tabs (the part's `enforcePartOptions`, as its compact mode uses). The coordinator sets the attribute only on the window it binds as the File window (`tool:files`), and its chrome CSS hides tab rows everywhere else, so the main window and the Agent chat and other pop-outs keep no tab row. The guard opens no window of its own: whatever is not one of the three pieces (a file, untitled text, Settings, a terminal, any VSCodium or extension page) becomes a tab of the File window. The build refuses a pin without exactly one anchor; `release.js` allows that workbench file for this patchset only. |

## Shared workspace behavior preserved

- Left Agents hierarchy above Accounts; fresh2:1 sizing, valid owner-resized sizes retained.
- Center Agent Audit/Follow/Diffs, optional Chat, including exact named Swarm actor/descendant.
- Independent persistent right-hand Overseer conversation. Managed selection preserves explicit
  direct actor, drafts and scroll; direct mode changes content rather than removing inspection.
- Grid has at most9 identities per page, independent filtering/paging/modes/drafts and readable
  narrow tiles with vertical scroll. No collapsing controls to make a check pass.
- Real owned resource primary remains nonpreview; an ordinary Overseer panel saved by an older
  build is closed when restored, not migrated. Safe Reset preserves owner text and refuses
  unsupported/unsafe transfer instead of discarding buffers.

## Source audit and new changes

The current source pass covered startup restoration, exact primary ownership, shared
manual account selection and host URL persistence, native window roles and native transfer guards,
update idle leases/launch refusal/rollback/data-schema checks, profile import/removal, patch budget,
canonical branding and the isolated benchmark reader path. Shared product implementations were
reused rather than rebuilt. This is source review, not a passing validation record.

- `a902ca4c`: native recipe capture/assertUnchanged using the existing main packager helper;
  explicit recipe/dirty/input identity and separately unqualified supplied VSIX payload. Release
  signing/publishing rejects assemblies without captured clean recipe provenance. No gate receipt
  producer/schema or source claim based on a12-character daemon stamp was introduced.
- `be713662`: accessible saved native bounds no longer jump merely because monitor identifiers,
  scale or work areas changed. Truly inaccessible windows recover to the primary display without
  automatic show/focus; explicit owner Move retains its intentional focus behavior.
- `081a7084`: import copies are staged and their internal symlinks normalized into the copied
  extension. The destination no longer depends on the source VS Code profile; external symlinks
  remain refused. Source settings/extensions/credentials are never modified.
- `f0e64ee4`: restored the two existing benchmark reader dependencies and an actual launched-HOME
  guard; the exact primary resource scheme now has a branded public label, without changing URI,
  drafts, saved state or the ordinary editor's labels.

The canonical shared-release consumer is implemented against the actual c4c31b22 API; see
RECEIPT-CONSUMER.md. It is evidence-only, loads a pinned existing reader from an explicit shared
root and revalidates raw receipts, shared source and actual complete native payload/coverage.
No producer/schema or duplicated gate is added. The default native map deliberately remains
pending/ineligible and every missing proof/platform/performance obligation is retained. Gate
adoption and actual accepted receipts remain external evidence dependencies, not reasons to
defer consumer implementation. The branch remains in progress pending parent source review and
all intended source integration; it has not been marked ready. Source progress is pushed normally.

## Minimal final verification plan, after implementation freeze and parent loan

1. Source-only review of the final combined tree and the adopted shared receipt interface; once
   permitted, run only affected meaningful provider/layout/window/provenance/import/helper checks.
   Include reachable-after-display-change and external/internal/absolute symlink copy cases.
2. Build one exact shared VSIX and one isolated native wrapper, counting preparation separately;
   retain member bytes/modes, normal daemon identity and recipe/payload provenance independently.
   Consume the qualified shared gate once; do not run a second complete suite for standalone.
3. Exercise changed native host boundaries with current Agent/primary/Grid/Swarm visuals, real
   native tabs/drafts/cursor/dirty files, an ordinary panel saved by an older build closed on restore
   (not migrated; owner: no backward compatibility with old Overseer versions) and same-resource reload; native
   pop-out/restore/offscreen/Reset and actual update/bad-input/rollback journeys remain required.
4. Reuse earlier editor/Git/debug/account/permission/removal proof only after exact dependency
   review. Run the same-pin startup/memory measurement once after actual source readiness and
   retained-cause review; preserve20% criterion and any measured failure.
5. Complete actual Developer ID/notarization/OS trust and physical owner observations when the
   necessary authority/devices are available. Report exact manual steps; never request credentials,
   unlock the Mac, sign out accounts or interrupt production/owner runs.

No qualification, release, merge or deployment is performed by this source workstream.
