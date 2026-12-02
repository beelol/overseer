// Source-defined obligations; pending review is deliberately ineligible, never an accepted receipt.
module.exports={
 "schema": 1,
 "review": {
  "status": "pending",
  "evidence": [
   "Source inventory reconciled to canonical producer c4c31b227d4eb2ef2be47cfe065eeb3af173eac0:102 ordinary UI identities plus10 normal-parallel browser cohorts. Source inventory is not native qualification approval.",
   "Source obligations now also include the private composer-restoration and swarm-hierarchy cases. Review stays pending; this does not accept a native map or qualify an integrated release.",
   "Private automatic-policy retains four independent mode combinations, account-ID exclusions, empty allowance and restart without replacing the two-client concurrency scenario. Native approval remains pending."
  ],
  "sourcePaths": [
   "standalone/full-receipt.js",
   "standalone/native-receipt-map.js",
   "standalone/qualify.js",
   "standalone/shared-receipt-reader.js",
   "test/standalone/app-copy.js",
   "test/standalone/checked-processes.js",
   "test/standalone/editor-support.js",
   "test/standalone/network-log.js",
   "test/standalone/observer-install.js",
   "test/standalone/ownership-evidence.js",
   "test/standalone/permission-support.js",
   "test/standalone/scenario-editor.js",
   "test/standalone/scenario-extensions.js",
   "test/standalone/scenario-network-identity.js",
   "test/standalone/scenario-ownership.js",
   "test/standalone/scenario-permission.js",
   "test/standalone/scenario-reset-visible.js",
   "test/standalone/scenario-shared-clients.js",
   "test/standalone/scenario-startup.js",
   "test/standalone/scenario-update.js",
   "test/standalone/scenario-windows.js",
   "test/standalone/startup-support.js",
   "test/standalone/visible-children.js",
   "test/standalone/visible-reset-support.js",
   "test/ui/cdp.js",
   "test/ui/harness.js",
   "test/ui/quiet-launch.js",
   "test/ui/editor-processes.js",
   "test/ui/scenario-automatic-policy.js",
   "test/standalone/scenario-viewport.js"
  ]
 },
 "sharedInventorySource": "c4c31b227d4eb2ef2be47cfe065eeb3af173eac0",
 "requiredHostIds": [
  "startup-activation",
  "editor-input-diffs",
  "native-tabs-focus",
  "reload-restoration",
  "detached-windows-reset",
  "permissions",
  "shared-daemon-accounts",
  "extension-compatibility",
  "ecosystem-identity",
  "update-rollback"
 ],
 "hosts": [
  {
   "id": "startup-activation",
   "driverPaths": [
    "test/standalone/scenario-startup.js",
    "test/standalone/startup-support.js",
    "test/ui/harness.js",
    "test/ui/cdp.js",
    "test/ui/quiet-launch.js",
    "test/standalone/checked-processes.js"
   ],
   "nativePaths": [
    "overseer-native/coordinator.mjs",
    "overseer-native/geometry.cjs",
    "overseer-native/bootstrap.mjs"
   ],
   "vsixMembers": [
    "extension/src/extension.js",
    "extension/src/standalone.js",
    "extension/package.json"
   ],
   "requiredChecks": [
    "exact isolated fixture daemon authority",
    "generic startup chrome stays tucked away",
    "reload replaces the actual workbench document",
    "restart restores exact selected Agent and selected sidebar",
    "restart keeps the same private daemon and actors"
   ],
   "retainedEvidence": [
    "docs/verification/standalone/full-parity/startup02-qualification.json"
   ],
   "remaining": "Prior startup31check proof needs exact current dependency comparison; fresh-only eager bootstrap additionally requires its own guard/source proof and actual activation breadcrumb."
  },
  {
   "id": "editor-input-diffs",
   "driverPaths": [
    "test/standalone/scenario-editor.js",
    "test/standalone/editor-support.js",
    "test/standalone/observer-install.js",
    "test/ui/harness.js",
    "test/ui/cdp.js",
    "test/ui/quiet-launch.js",
    "test/standalone/checked-processes.js"
   ],
   "nativePaths": [
    "overseer-native/coordinator.mjs",
    "overseer-native/geometry.cjs"
   ],
   "vsixMembers": [
    "extension/src/extension.js",
    "extension/src/standalone.js",
    "extension/package.json"
   ],
   "requiredChecks": [
    "mature editor edits and saves actual bytes",
    "native undo restores original model and disk",
    "native redo restores edited model and disk through exact reverse states",
    "two real editor cursors change both lines",
    "native find/replace changes both real matches",
    "native Git stage changes the actual fixture index",
    "native Git diff renders original and modified text",
    "native Git commit uses the actual index and UI message",
    "real bundled debugger stops on the actual breakpoint",
    "mature editing stays beside actual native Agent Audit and separate Overseer"
   ],
   "retainedEvidence": [
    "docs/verification/evidence/ui/standalone-editor03/result.json"
   ],
   "remaining": "Reuse35check editor/Git/debug/YAML/trust proof only after each actual native and VSIX dependency compares equal; old container SHA alone is not current qualification."
  },
  {
   "id": "native-tabs-focus",
   "driverPaths": [
    "test/standalone/scenario-ownership.js",
    "test/standalone/ownership-evidence.js",
    "test/standalone/scenario-reset-visible.js",
    "test/standalone/visible-reset-support.js",
    "test/ui/harness.js",
    "test/ui/cdp.js",
    "test/ui/quiet-launch.js",
    "test/standalone/checked-processes.js"
   ],
   "nativePaths": [
    "overseer-native/coordinator.mjs",
    "overseer-native/geometry.cjs"
   ],
   "vsixMembers": [
    "extension/src/extension.js",
    "extension/src/standalone.js",
    "extension/package.json"
   ],
   "requiredChecks": [
    "all three roles and two Agents have exact owner/native identities",
    "existing dirty tab transferred out of main before any auxiliary Quick Open",
    "Reset preserves actual Agent side-bar selection"
   ],
   "retainedEvidence": [],
   "remaining": "Normal-focus ownership, native tab transfer and selection assertions remain actual host boundaries. Hidden opacity0 evidence cannot qualify pointer/focus/normal Reset behavior."
  },
  {
   "id": "reload-restoration",
   "driverPaths": [
    "test/standalone/scenario-windows.js",
    "test/standalone/scenario-startup.js",
    "test/standalone/startup-support.js",
    "test/ui/harness.js",
    "test/ui/cdp.js",
    "test/ui/quiet-launch.js",
    "test/standalone/checked-processes.js"
   ],
   "nativePaths": [
    "overseer-native/coordinator.mjs",
    "overseer-native/geometry.cjs"
   ],
   "vsixMembers": [
    "extension/src/extension.js",
    "extension/src/standalone.js",
    "extension/package.json"
   ],
   "requiredChecks": [
    "process restart restores independent role windows",
    "dirty buffer survived detach restart and Reset without saving over disk",
    "window actions did not create or fork a run"
   ],
   "retainedEvidence": [],
   "remaining": "Retained hidden five-window proof covers process restoration only at its exact dependencies. Actual visible dirty-tab transfer/restoration and physical unavailable-screen recovery remain separately open."
  },
  {
   "id": "detached-windows-reset",
   "driverPaths": [
    "test/standalone/scenario-reset-visible.js",
    "test/standalone/visible-reset-support.js",
    "test/standalone/visible-children.js",
    "test/ui/harness.js",
    "test/ui/cdp.js",
    "test/ui/quiet-launch.js",
    "test/standalone/checked-processes.js"
   ],
   "nativePaths": [
    "overseer-native/coordinator.mjs",
    "overseer-native/geometry.cjs"
   ],
   "vsixMembers": [
    "extension/src/extension.js",
    "extension/src/standalone.js",
    "extension/package.json"
   ],
   "requiredChecks": [
    "all five own shells remain normally visible",
    "restart restores all exact role/actor documents",
    "actual auxiliary dirty model survived process restart",
    "real normal-focus Reset leaves one canonical native main",
    "Reset returns the actual visible conversation and canonical original layout",
    "Reset transferred actual dirty model without saving over disk",
    "Reset retains orchestration session draft and no duplicate run",
    "all exact owned app/daemon/Program children retired with checked process0"
   ],
   "retainedEvidence": [],
   "remaining": "Approved visible check remains unconsumed. Real screen removal, offscreen correction, OS restart and assistive-input checks are not simulated by the hidden driver."
  },
  {
   "id": "permissions",
   "driverPaths": [
    "test/standalone/scenario-permission.js",
    "test/standalone/permission-support.js",
    "test/ui/harness.js",
    "test/ui/cdp.js",
    "test/ui/quiet-launch.js",
    "test/standalone/checked-processes.js"
   ],
   "nativePaths": [
    "overseer-native/coordinator.mjs",
    "overseer-native/geometry.cjs"
   ],
   "vsixMembers": [
    "extension/src/extension.js",
    "extension/src/standalone.js",
    "extension/package.json"
   ],
   "requiredChecks": [
    "current bound Agent Chat offers actual permission controls",
    "rapid Allow once double click grants exactly one authority",
    "rendered Deny reaches its authoritative run once",
    "reconnected card answers the same request exactly once",
    "replaying the prior control cannot answer its replacement",
    "the current replacement still accepts its own explicit answer"
   ],
   "retainedEvidence": [
    "docs/verification/standalone/full-parity/permission-native.json",
    "docs/verification/standalone/full-parity/permission-native-durable.json",
    "docs/verification/standalone/full-parity/permission-official.json"
   ],
   "remaining": "Full native12check and official11check paired authority/reconnect/replacement proof located (native23473, official93092); retain exact old-source bindings and compare dependencies instead of repeating this complete unchanged matrix."
  },
  {
   "id": "shared-daemon-accounts",
   "driverPaths": [
    "test/standalone/scenario-shared-clients.js",
    "test/ui/harness.js",
    "test/ui/cdp.js",
    "test/ui/quiet-launch.js",
    "test/standalone/checked-processes.js"
   ],
   "nativePaths": [
    "overseer-native/coordinator.mjs"
   ],
   "vsixMembers": [
    "extension/src/extension.js",
    "extension/src/standalone.js",
    "extension/package.json"
   ],
   "requiredChecks": [
    "Both packaged production protocol clients share one private daemon, see each other\u2019s runs, and survive the other client closing."
   ],
   "retainedEvidence": [
    "docs/verification/standalone/full-parity/data-removal-qualification/qualification.json",
    "docs/verification/standalone/full-parity/data-removal-qualification/journey.log",
    "standalone/AC-MAP.md"
   ],
   "remaining": "Actual successful shared-client/data-removal proof located: driver7e87f6f2, product42981b71, plus PR414/ad35b0f0 prior paired account journey. Its console observations must be raw-marker bound, not invented result.checks. Compare exact dependencies; personal live account remains explicit owner scope."
  },
  {
   "id": "extension-compatibility",
   "driverPaths": [
    "test/standalone/scenario-extensions.js",
    "test/ui/harness.js",
    "test/ui/cdp.js",
    "test/ui/quiet-launch.js",
    "test/standalone/checked-processes.js"
   ],
   "nativePaths": [
    "product.json",
    "overseer-native/coordinator.mjs"
   ],
   "vsixMembers": [
    "extension/src/extension.js",
    "extension/src/standalone.js",
    "extension/package.json"
   ],
   "requiredChecks": [
    "OpenVSX is the sole preconfigured public gallery",
    "installed local extension activates",
    "incompatible engine is refused without installation",
    "native engine explanation names Overseer"
   ],
   "retainedEvidence": [
    "docs/verification/evidence/ui/standalone-extensions06/result.json"
   ],
   "remaining": "Current10check local extension compatibility proof is retained; compare exact dependencies. OpenVSX service/third-party changes are outside source equivalence."
  },
  {
   "id": "ecosystem-identity",
   "driverPaths": [
    "test/standalone/scenario-network-identity.js",
    "test/standalone/network-log.js",
    "test/ui/harness.js",
    "test/ui/cdp.js",
    "test/ui/quiet-launch.js",
    "test/standalone/checked-processes.js"
   ],
   "nativePaths": [
    "product.json",
    "overseer-native/coordinator.mjs"
   ],
   "vsixMembers": [
    "extension/src/extension.js",
    "extension/src/standalone.js",
    "extension/package.json"
   ],
   "requiredChecks": [
    "product disables telemetry and omits Marketplace endpoints",
    "native About menu names Overseer",
    "actual home rendered in Overseer Dark",
    "actual home rendered in Overseer Light",
    "actual home rendered in Overseer",
    "captured lifecycle destinations are confined to documented gallery and loopback"
   ],
   "retainedEvidence": [
    "docs/verification/evidence/ui/standalone-network07/result.json"
   ],
   "remaining": "Native current9check identity/network proof is retained; compare exact dependencies. Chromium destinations do not prove Node/libc-wide network absence; OS About/Finder/Dock remain separate."
  },
  {
   "id": "update-rollback",
   "driverPaths": [
    "test/standalone/scenario-update.js",
    "test/standalone/app-copy.js",
    "test/ui/harness.js",
    "test/ui/cdp.js",
    "test/ui/quiet-launch.js",
    "test/standalone/checked-processes.js"
   ],
   "nativePaths": [
    "overseer-native/update.cjs",
    "overseer-native/atomic-update.cjs",
    "overseer-native/update-host.cjs",
    "overseer-native/update-launch.cjs",
    "overseer-native/deploy-lease.cjs"
   ],
   "vsixMembers": [
    "extension/src/extension.js",
    "extension/src/standalone.js",
    "extension/package.json"
   ],
   "requiredChecks": [
    "running app defers replacement with both artifacts intact",
    "real active-run lease refuses replacement without touching apps",
    "idle transaction installs and launches actual replacement",
    "replacement reconnects to same daemon with profile/run/worktree retained",
    "compatible rollback launches prior actual application",
    "rollback reconnects without replacing daemon/profile/run/worktree"
   ],
   "retainedEvidence": [
    "docs/verification/standalone/full-parity/update08-qualified-20261105/result.json",
    "docs/verification/standalone/full-parity/update08-qualified-20261105/command.log",
    "docs/verification/standalone/full-parity/update08-qualified-20261105/cleanup.json"
   ],
   "remaining": "Actual repaired54240 passes9/9 with exactbf5da5f1/bf18 artifact, real lease, replacement/reconnect/compatible rollback and checkedprocess0. Bind this current raw proof. Signed HTTPS, interruption/signature/digest, failed host readiness, schema incompatibility and Gatekeeper/notary remain explicit separate Verify gaps."
  }
 ],
 "caseMappings": [
  {
   "id": "ui:account-shown",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-account-shown.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:accounts",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-accounts.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:agent-grid",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-agent-grid.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:agent-head",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "editor-input-diffs"
   ],
   "sourcePaths": [
    "test/ui/scenario-agent-head.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:agent-notices",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-agent-notices.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:answer-waiting",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-answer-waiting.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:arrangement",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "editor-input-diffs"
   ],
   "sourcePaths": [
    "test/ui/scenario-arrangement.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:audio",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-audio.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:audit",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-audit.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:audit-retention",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-audit-retention.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:auto-continuity",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-auto-continuity.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:auto-root",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-auto-root.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:automatic-accounts",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-automatic-accounts.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:away",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-away.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:brand",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "ecosystem-identity",
    "extension-compatibility"
   ],
   "sourcePaths": [
    "test/ui/scenario-brand.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:center",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-center.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:chat",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-chat.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:clear-prose",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-clear-prose.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:composer",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-composer.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:composer-friction",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-composer-friction.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:composer-responsive",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-composer-responsive.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:continuity",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "reload-restoration"
   ],
   "sourcePaths": [
    "test/ui/scenario-continuity.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:continuity-persist",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "reload-restoration"
   ],
   "sourcePaths": [
    "test/ui/scenario-continuity-persist.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:continuity-settings",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "reload-restoration"
   ],
   "sourcePaths": [
    "test/ui/scenario-continuity-settings.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:conversation",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "reload-restoration"
   ],
   "sourcePaths": [
    "test/ui/scenario-conversation.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:dragout",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "detached-windows-reset"
   ],
   "sourcePaths": [
    "test/ui/scenario-dragout.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:endings",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-endings.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:first-click",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "reload-restoration"
   ],
   "sourcePaths": [
    "test/ui/scenario-first-click.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:follow",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "editor-input-diffs"
   ],
   "sourcePaths": [
    "test/ui/scenario-follow.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:follow-attribution",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "editor-input-diffs",
    "reload-restoration"
   ],
   "sourcePaths": [
    "test/ui/scenario-follow-attribution.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:followups",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-followups.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:gallery",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-gallery.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:goals",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-goals.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:grid-entry",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "detached-windows-reset"
   ],
   "sourcePaths": [
    "test/ui/scenario-grid-entry.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:grid-focus",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "detached-windows-reset"
   ],
   "sourcePaths": [
    "test/ui/scenario-grid-focus.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:grid-live",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-grid-live.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:grid-navigation",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "detached-windows-reset"
   ],
   "sourcePaths": [
    "test/ui/scenario-grid-navigation.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:grid-restoration",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "reload-restoration"
   ],
   "sourcePaths": [
    "test/ui/scenario-grid-restoration.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:grid-workspace",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "reload-restoration",
    "detached-windows-reset"
   ],
   "sourcePaths": [
    "test/ui/scenario-grid-workspace.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:history",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-history.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:home",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "reload-restoration"
   ],
   "sourcePaths": [
    "test/ui/scenario-home.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:home-input",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-home-input.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:home-overseer",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "reload-restoration"
   ],
   "sourcePaths": [
    "test/ui/scenario-home-overseer.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:hunks",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "editor-input-diffs"
   ],
   "sourcePaths": [
    "test/ui/scenario-hunks.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:inventory",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-inventory.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:keyboard",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-keyboard.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:keys-on-screen",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-keys-on-screen.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:less-tool-noise",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-less-tool-noise.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:look",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "ecosystem-identity",
    "extension-compatibility"
   ],
   "sourcePaths": [
    "test/ui/scenario-look.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:main",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-main.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:managed-agent",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "reload-restoration"
   ],
   "sourcePaths": [
    "test/ui/scenario-managed-agent.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:modes",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "detached-windows-reset"
   ],
   "sourcePaths": [
    "test/ui/scenario-modes.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:mods",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "ecosystem-identity",
    "extension-compatibility"
   ],
   "sourcePaths": [
    "test/ui/scenario-mods.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:mods-compare",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "ecosystem-identity",
    "extension-compatibility"
   ],
   "sourcePaths": [
    "test/ui/scenario-mods-compare.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:narrow-chat",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-narrow-chat.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:native-unsupported",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "permissions"
   ],
   "sourcePaths": [
    "test/ui/scenario-native-unsupported.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:notify",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-notify.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:notify-agents",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-notify-agents.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:one-signin",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-one-signin.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:one-view",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "reload-restoration"
   ],
   "sourcePaths": [
    "test/ui/scenario-one-view.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:overseer-account",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-overseer-account.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:overseer-window",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "reload-restoration",
    "detached-windows-reset"
   ],
   "sourcePaths": [
    "test/ui/scenario-overseer-window.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:oversight",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-oversight.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:own-layout",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "editor-input-diffs",
    "reload-restoration"
   ],
   "sourcePaths": [
    "test/ui/scenario-own-layout.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:parity",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-parity.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:phone-access",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-phone-access.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:place",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "editor-input-diffs"
   ],
   "sourcePaths": [
    "test/ui/scenario-place.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:popout",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "editor-input-diffs",
    "detached-windows-reset"
   ],
   "sourcePaths": [
    "test/ui/scenario-popout.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:pr",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "editor-input-diffs"
   ],
   "sourcePaths": [
    "test/ui/scenario-pr.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:primary-conversation",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "reload-restoration"
   ],
   "sourcePaths": [
    "test/ui/scenario-primary-conversation.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:queue-pause",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-queue-pause.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:restore",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "editor-input-diffs",
    "reload-restoration"
   ],
   "sourcePaths": [
    "test/ui/scenario-restore.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:review",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "editor-input-diffs"
   ],
   "sourcePaths": [
    "test/ui/scenario-review.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:review-compare",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "editor-input-diffs"
   ],
   "sourcePaths": [
    "test/ui/scenario-review-compare.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:review-files",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "editor-input-diffs"
   ],
   "sourcePaths": [
    "test/ui/scenario-review-files.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:review-marks",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "editor-input-diffs"
   ],
   "sourcePaths": [
    "test/ui/scenario-review-marks.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:review-merge",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "editor-input-diffs"
   ],
   "sourcePaths": [
    "test/ui/scenario-review-merge.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:review-width",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-review-width.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:scopes",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "editor-input-diffs"
   ],
   "sourcePaths": [
    "test/ui/scenario-scopes.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:sidebar",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-sidebar.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:sidebar-search",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-sidebar-search.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:signin",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-signin.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:swarm-account-start",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-swarm-account-start.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:swarm-allowance",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-swarm-allowance.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:swarm-native-start",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-swarm-native-start.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:swarm-scale",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-swarm-scale.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:swarm-status",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-swarm-status.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:swarm-worktrees",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-swarm-worktrees.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:talk",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-talk.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:theme",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "ecosystem-identity",
    "extension-compatibility"
   ],
   "sourcePaths": [
    "test/ui/scenario-theme.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:trouble",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-trouble.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:trust",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "permissions"
   ],
   "sourcePaths": [
    "test/ui/scenario-trust.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:tstack-library",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "ecosystem-identity",
    "extension-compatibility"
   ],
   "sourcePaths": [
    "test/ui/scenario-tstack-library.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:tui-parity",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-tui-parity.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:usage",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-usage.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:view-navigation-order",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "reload-restoration"
   ],
   "sourcePaths": [
    "test/ui/scenario-view-navigation-order.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:voice",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-voice.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:voice-turn-on",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus"
   ],
   "sourcePaths": [
    "test/ui/scenario-voice-turn-on.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:windows",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "editor-input-diffs",
    "reload-restoration",
    "detached-windows-reset"
   ],
   "sourcePaths": [
    "test/ui/scenario-windows.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "ui:zero-friction",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "editor-input-diffs"
   ],
   "sourcePaths": [
    "test/ui/scenario-zero-friction.js"
   ],
   "reason": "Shared payload assertions retain this scenario; actual installed webview/command/tab authority must satisfy the listed native host contracts."
  },
  {
   "id": "browser:Automatic accounts rendered contract",
   "kind": "shared",
   "nativeBoundaries": [],
   "reason": "Explicit isolated Chromium cohort: shipped renderer DOM/CSS/messages only; native activation, window geometry/focus, editor tabs and OS input remain in native host cases."
  },
  {
   "id": "browser:16 popover layouts",
   "kind": "shared",
   "nativeBoundaries": [],
   "reason": "Explicit isolated Chromium cohort: shipped renderer DOM/CSS/messages only; native activation, window geometry/focus, editor tabs and OS input remain in native host cases."
  },
  {
   "id": "browser:10 composer widths",
   "kind": "shared",
   "nativeBoundaries": [],
   "reason": "Explicit isolated Chromium cohort: shipped renderer DOM/CSS/messages only; native activation, window geometry/focus, editor tabs and OS input remain in native host cases."
  },
  {
   "id": "browser:AC-260 repository picker",
   "kind": "shared",
   "nativeBoundaries": [],
   "reason": "Explicit isolated Chromium cohort: shipped renderer DOM/CSS/messages only; native activation, window geometry/focus, editor tabs and OS input remain in native host cases."
  },
  {
   "id": "browser:Home layout (20 messages, two sizes)",
   "kind": "shared",
   "nativeBoundaries": [],
   "reason": "Explicit isolated Chromium cohort: shipped renderer DOM/CSS/messages only; native activation, window geometry/focus, editor tabs and OS input remain in native host cases."
  },
  {
   "id": "browser:4 Agent Grid filters",
   "kind": "shared",
   "nativeBoundaries": [],
   "reason": "Explicit isolated Chromium cohort: shipped renderer DOM/CSS/messages only; native activation, window geometry/focus, editor tabs and OS input remain in native host cases."
  },
  {
   "id": "browser:Agent transcripts T01-T07 (12 contexts)",
   "kind": "shared",
   "nativeBoundaries": [],
   "reason": "Explicit isolated Chromium cohort: shipped renderer DOM/CSS/messages only; native activation, window geometry/focus, editor tabs and OS input remain in native host cases."
  },
  {
   "id": "browser:Audit presentation matrix (32 cases)",
   "kind": "shared",
   "nativeBoundaries": [],
   "reason": "Explicit isolated Chromium cohort: shipped renderer DOM/CSS/messages only; native activation, window geometry/focus, editor tabs and OS input remain in native host cases."
  },
  {
   "id": "browser:Agent notices B01 (7 predicates)",
   "kind": "shared",
   "nativeBoundaries": [],
   "reason": "Explicit isolated shipped-renderer browser cohort in the canonical gate. Original corresponding native UI and native Grid embedding/focus/window obligations remain mapped separately; this does not qualify native transfer or geometry."
  },
  {
   "id": "browser:Review width B02 (6 predicates)",
   "kind": "shared",
   "nativeBoundaries": [],
   "reason": "Explicit isolated shipped-renderer browser cohort in the canonical gate. Original corresponding native UI and native Grid embedding/focus/window obligations remain mapped separately; this does not qualify native transfer or geometry."
  },
  {
   "id": "ui:composer-restoration",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "reload-restoration",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-composer-restoration.js"
   ],
   "reason": "Retain the exact packaged private restart/hierarchy assertions, native command/tab identity and shared-daemon boundaries. Source registration alone is not native qualification."
  },
  {
   "id": "ui:swarm-hierarchy",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "reload-restoration",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-swarm-hierarchy.js",
    "test/ui/swarm-hierarchy-fixture.js",
    "test/ui/host-api.js",
    "test/ui/host-probe/extension.js"
   ],
   "reason": "Retain the exact packaged private restart/hierarchy assertions, native command/tab identity and shared-daemon boundaries. Source registration alone is not native qualification."
  },
  {
   "id": "ui:automatic-policy",
   "kind": "native",
   "hostIds": [
    "startup-activation",
    "native-tabs-focus",
    "reload-restoration",
    "shared-daemon-accounts"
   ],
   "sourcePaths": [
    "test/ui/scenario-automatic-policy.js"
   ],
   "reason": "Actual packaged policy controls and native client restart retain their host obligations. Does not replace two-client concurrency or provider launch identity proof."
  }
 ],
 "gaps": [
  "All102 packaged UI identities retain native host obligations; only10 explicitly isolated normal-parallel browser cohorts classify as shared. Other gate configurations fail the exact inventory match until reviewed.",
  "Resolve each host remaining field, exact dependency equivalence, typed retained raw-result bindings and visible/physical gaps before approving this map.",
  "Shared-client retained reporter uses console observations; bind its actual raw marker without fabricating result.checks. Ecosystem and local extension proof are separate required hosts, retaining both original results.",
  "No full-parity approval follows from a complete inventory. Performance p95 still exceeds20%; signed release and owner-only physical checks remain open.",
  "Historical native driver source files and dependencies must be made available through an explicit reviewed native-source-root/map; absent files do not permit a pass. Complete installed VSIX member binding now rejects partial oldhost runtime bindings; reviewed actual source equivalence remains necessary.",
  "Actual native requested640 viewport clips the primary by18px in BOTH hosts. Explicit standalone/scenario-viewport diagnostic retains its unchanged bounds assertion and fails at640. Existing normal packaged scenarios remain required. Three-theme supported-width proof cannot close this narrow gap."
 ]
};
