# Persistent Overseer workspace

This is the shared VS Code/standalone default, including **Open Overseer View**. Acceptance lives in [AC-305/306](../overseer-rfc.md#persistent-workspace-and-named-swarm-hierarchy--owner-clarification), with global navigation/primary separation in AC-48/72. This document describes intended behavior, not verified delivery.

## Default regions

- Left: Agents hierarchy above Accounts, approximately2:1 of available vertical space; each scrolls independently.
- Center: the selected agent's Agent view, starting on Audit, with Follow and Diffs. No agent selected leaves a useful inspection empty state.
- Right: primary Overseer conversation, with its independent draft and scroll. Managed selection and managed launch never turn it into that agent’s chat.

Explicit direct-agent mode and deliberate optional Agent Chat remain intentional actions; inspecting an agent is neither. Direct mode changes the primary chat content/binding only: inspection stays in the center and chat stays on the right before and after a file edit. Closing inspection keeps a useful center empty state; it never recenters the primary. Grid keeps these region roles in direct mode too. Saved one-pane direct layouts migrate without changing that conversation, draft or scroll. Audit remains the default, and incoming edits do not override deliberate Audit/Diffs choices. Follow, when selected, still brings real file edits forward within the retained timing bound. The former AC-73 single-chat placement is superseded; its file, typing, pin, manual-choice and restoration checks remain required under the new regions. Keep real editor/text support and existing branded components. Grid is an independently openable center tab/window with its existing nine-per-page contract. Do not open all Swarm worker tabs merely because a folder expands.

Open Overseer View reveals this workspace from another editor or Explorer. Ordinary events/agent selection do not reset owner resizing or detached layouts. On fresh/default creation, use the specified split; native minimum heights/widths may constrain narrow windows without rebinding the chat. Reset Overseer Layout gathers only Overseer-owned regions and windows into their default roles, retaining dirty text, drafts, identity and valid saved sidebar proportions; it must not blindly reset unrelated IDE view locations. Existing standalone missing-display recovery and Reset safety still apply.

## Swarm instances

The instance folder uses actual persisted Swarm identity and name. A generic extra Swarms folder is unnecessary. Existing director/capacity/job information stays inside that instance, with actual workers/native descendants nested beneath their true parent. A native child retains its exact actor identity and supported/read-only controls; shared files do not justify substituting its parent. Duplicate names are distinguished by stable IDs and useful descriptions, not merged.

Use authoritative membership and existing bounded paging/lookup to find active instances even behind the recent history page. Do not manufacture group membership from an agent’s prose, infer a Swarm from a similar title, load all historic jobs, or grant new launch authority. Preserve non-Swarm rows, lazy job paging, filters and existing commands. A stale/unavailable summary remains honest and recoverable without silently misclassifying an active worker as an unrelated agent.

## Compact controls and retained conversation

Continuity and Auto remain persistent controls. Narrow layouts may show their mark and adjacent chevron with exact state in the accessible name and hover title. Full account details remain readable in the wrapping footer while the harness/model chip stays compact.

The static composer budget measures its controls and footer under the original normalization and guidance allowance. Retained conversation is measured separately and remains subject to the full primary/chat budget. Complete-body overflow, long-word and accessible-name checks still apply; history or drafts must not be hidden to make a smaller budget pass (AC-81).

## Delivery and verification

Shared current candidate ownership is extension/src/extension.js, extension/src/arrangement.js, extension/src/overseer-window.js, extension/src/layout.js, extension/src/standalone-windows.js and extension/package.json for workspace routing/layout; extension/src/views.js for hierarchy projection. Candidate modules are not all deployed main. Use existing host adapters and components, rather than duplicating an app-specific hierarchy or replacing the text editor. Implementation branches own separate files and reconcile before qualification.

Implement the slice completely, then run relevant pure contracts and actual packaged interactions. Native capture must observe the real built-in extension payload, not a stale manifest or synthetic render. Retain matching center/right/left screenshots and exact source/artifact references, checking useful refusal/restore paths and cleanup. Main records stay partial/open until every Verify clause is met on the relevant host. Physical multi-display/focus/signing checks remain separate owner/platform gaps. Audio and new TUI work stay parked.
