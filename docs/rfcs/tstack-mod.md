# tstack as an Overseer Mod

Owner request: bundle https://github.com/t3dotgg/tstack as an independently selectable Mod, alongside Trail Code and RTK. This is a collection of agent skills, not a web application starter. Upstream is pinned at `1085050f3baed1ac724caa4a8166145fb2ac88af` under MIT.

## Behavior

Install adds tstack to the existing Mod library. Existing all-agent, repository, watcher, Overseer and agent bindings decide where it is enabled. Keep all nine upstream skill names, descriptions, dependencies, supporting files and license. Skills remain on demand; do not concatenate their bodies into every prompt. Import and enabling run no helper program.

The manifest declares each skill's name, entrypoint and exact file hashes, including support files and executable helpers. Existing bounded, no-follow import and immutable bundle fingerprints remain authoritative. Reject missing, duplicate, escaping, symlinked, tampered or oversized inputs. No source download occurs at run time.

Enabled bundles are materialized under Overseer's private run/turn data. Use qualified native discovery: Claude session plugin-directory delivery and OpenCode private skills paths are implemented for the reviewed pinned bundle. Codex app-server uses acknowledged process-local standalone skill roots with exact catalog validation before creating or resuming a thread. No marketplace installation or owner configuration change is required. The separate Codex CLI exec transport remains unsupported. Verify against installed harnesses before claiming support; configuration enablement alone is not proof of discovery. Never install into owner-global skill folders, edit account configuration or change owner worktrees. Preserve native approvals and existing permission mode. Helpers execute only through the agent's ordinary approved tools, never through import or a background Mod install hook.

Existing binding precedence, immutable turn snapshots and telemetry apply. Disabled or removed bundles disappear from the next qualified turn; previous conversation history cannot be erased. Handle native session refresh explicitly rather than silently keeping a disabled skill active. Report unsupported transports and missing cross-provider delegation honestly. Council/sol-loop cannot override the owner's allowed accounts/models, spend policy or delegation controls. Keep the upstream instructions as third-party data, subordinate to owner and repository instructions.

## Verification

AC-302 covers the exact bundled import and integrity boundary. AC-303 covers real native discovery, turn lifecycle and composition. Reuse existing Mods scope/precedence and isolation tests where their behavior is unchanged. Add focused parser/import, native launch and packaged Mods UI checks, then the necessary local integration gate. No GitHub Actions. Metadata-only harness discovery uses no model; any necessary live turn obeys the current account/model restrictions and runs once.

## Design decisions

Native skill delivery preserves on-demand behavior and relative support paths. Flattening all skills into rules would lose that behavior. Global installation would bypass per-agent Mod bindings and owner configuration isolation. Neither is an acceptable shortcut. A discovery probe confirmed that Codex `skills.config` enables/disables already-discovered skills but does not discover an arbitrary extra directory; do not implement it as an additive search path.

## Current qualification

See native delivery evidence (`docs/verification/evidence/tstack-native/qualification.md`) for exact installed versions, private launch/lifecycle and RTK composition checks, and the remaining AC303 gaps. Fresh metadata discovery does not certify resumed native sessions or helper/delegation behavior.

Scope and native lifecycle evidence (`docs/verification/evidence/tstack-native-scopes/qualification.md`) now covers native catalog persistence for OpenCode and actual Claude helper approval, plus ordinary binding precedence and explicit role boundaries. No inference is made about untested provider-visible or model-dependent behavior.

Codex native roots evidence (`docs/verification/evidence/tstack-codex-native/qualification.md`) supersedes the earlier marketplace-isolation gap. Installed native model-input and resume proof uses only synthetic loopback responses and does not certify model judgment or every native permission family.

Current packaged library qualification (`docs/verification/evidence/tstack-library/qualification.md`) covers the exact pin, nine names, scopes and support limitations at desktop and narrow widths. This does not certify model judgment.

Compare Mods may explicitly hold the reviewed tstack pin constant in every arm while varying Trail and RTK. Its immutable selection remains separate from ordinary scope changes. Removal refuses later delivery, preserves historical evidence and never substitutes another bundle. Native catalog overhead remains unknown unless measured. The planned verification is comparison composition (`docs/goals/mod-comparison-native-skills.md`).

Installed OpenCode server helper qualification (`docs/verification/evidence/tstack-opencode-helper/qualification.md`) proves on-demand body delivery, native reject/once, renewed permission and denied-result continuity. Its serve transport is recorded separately from production CLI run; no transport equivalence is inferred.

Actual production OpenCode CLI qualification (`docs/verification/evidence/tstack-opencode-cli/qualification.md`) proves real daemon staging, on-demand body and native ask/allow helper behavior. The noninteractive CLI can reject an ask policy and exit without a final turn marker; Audit retains the refusal and terminal status stays unknown. Native server permission answers remain a distinct transport capability.

Actual Codex helper qualification (`docs/verification/evidence/tstack-codex-helper/qualification.md`) now covers normal daemon staging, all nine plugin-qualified names, exact on-demand body and separate helper Cancel/Allow once approvals. Exact bare/qualified names retain private path, enabled and collision checks. This repairs a production discovery mismatch missed by the earlier bare-root probe.

Actual installed three-Mod composition (`docs/verification/evidence/tstack-three-mods/qualification.md`) qualifies fresh Trail context, on-demand tstack and actual RTK in one normal OpenCode daemon turn. Applied pins and source revision stay immutable; result and retrieval byte measurements remain independent. This deterministic local-provider check does not claim real-model quality or the separate AC301 four-arm outcome.

## Remaining review delegation

Code reconciliation: native tstack discovery/helper permissions and deterministic three-Mod composition are proven. There is no qualified tstack cross-provider named-review bridge. Existing Auto MCP accepts bounded work units chosen by the daemon and explicitly rejects parent/account/pinned-route overrides; it is not an exact named Sol or three-provider council API. Starting/expanding Auto or Swarm authority still follows the owner's existing confirmation boundary. Native harness child tools do not establish a shared Overseer account/model restriction by themselves. Do not grant new routes merely by installing skills, substitute a different reviewer, or label an unavailable delegate as a completed review. AC303 remains open for the controlled route and unavailable/allowed behavior; a paid model response alone would not supply that missing enforcement.
