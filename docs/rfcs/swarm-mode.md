# RFC: category-directed adaptive Swarm mode

Status: approved RFC with native product paths tested against deterministic harness fixtures.
The current criterion totals and remaining gaps are in
coverage.json (`docs/verification/swarm/coverage.json`) and
open-criteria.md (`docs/verification/swarm/open-criteria.md`). No paid live Swarm run is certified.
Date:
Scope: product behavior, integration boundaries, and acceptance criteria only.
Revision: director-led many-worker scope, continuous coordination, usable defaults, and
scenario-derived failure coverage. Supersedes the initial small-team framing.

## Purpose

Overseer should turn the user's available agents, accounts, and usage allowances into
useful completed work. Swarm decides whether a task benefits from delegation, how many
agents to run, and how to allocate work without consuming the capacity needed to finish.
More agents are not inherently better. A successful swarm may use one agent.

The intended experience is to give one director a category and objective, then let it
organize many subagents to complete the work. Working interpretation of **category**:
a named workstream such as backend, QA, or research, with its own scope, instructions,
backlog, and acceptance checks. This interpretation is proposed for review. A category
is not a provider, model tier, or mandatory repository boundary.

Concrete workflows, assignments, messages, expected artifacts, and injected failures are in
[the scenario specification](swarm-mode-scenarios.md). Those scenarios are part of this RFC;
the acceptance checklist in this file is the sole completion authority.

Workers normally inspect code, run commands/tests, and produce artifacts in their authorized
environment. VS Code is a control surface, not an implied test target. Starting a swarm never
closes the user's editor or runs Overseer's own UI/recovery test suite. Recovery tests below
are requirements for developing this feature, executed in isolated test environments.

The owner requested this RFC alongside separate automode and VS Code production-readiness
work. Its implementation is tracked separately by the Swarm verification ledger and
does not amend the other efforts' acceptance criteria. The numerical defaults below
are product policy for Swarm, not claims about provider limits.

## Handover and build order

The owner stopped the Auto and Swarm agents and gave both RFCs to the everything goal (`docs/goals/everything.md`), to build **together** on one branch, `claude/auto-swarm` (pull requests #2 and #3 keep their history; this branch continues from both). The owner's decisions:

- **One account authority.** Auto Mode owns shared account booking (`daemon/src/account_booking.rs`: account claim, window draw, app slot and workspace writer committed in one transaction, and the effects of a booked launch claimed once). Swarm consumes it and keeps only its category allocation and its job and attempt policy; it keeps no account ledger of its own (`swarm_reservations` is retired as an account authority).
- **Build order.** (1) the shared launch booking, tested (done at the handover: `6abf8d71`); (2) run and supervisor binding and recovery, so a held booking that becomes a process is counted once; (3) Swarm merged onto it, its admission moved to the shared booking; (4) the ordinary start, Auto and Swarm launch through the one transaction; (5) a normal "start a swarm" run end to end (Swarm's S0); (6) the remaining criteria, each only to the scope its evidence shows.
- **Partial merges.** When a slice is finished and tested (for example the shared booking and its callers), it may merge to main before the whole RFC is done; what remains stays partial or becomes new criteria, as AC-204 says.

State at the handover: Auto 14 of 40 core criteria verified (AUTO-AC-30 deferred); Swarm 4 of 64 verified, 57 partial, 3 unverified, S0 unverified and S1 to S5 partial. Most partial Swarm evidence runs on scripted workers and fixture policy; normal launches are not wired. Evidence indexes: `docs/verification/auto-mode/README.md` and `docs/verification/swarm/coverage.json` on the branch.

## Product decision

Recommend **Start swarm** within a category, or a **Swarm** toggle on a task that creates
a category-scoped swarm run. Off remains the default. Each run has one logical director
and potentially many workers; independent jobs may use different harnesses/accounts.
The category is reusable, while each run has an explicit objective, budget, and completion
condition. Keep execution-target selection separate:

| Selection | Swarm off | Swarm on |
| --- | --- | --- |
| Manual target | Existing selected-target behavior | Divide work only within the explicitly allowed target pool; a single selected target remains a valid pool |
| Auto target | Automode routes one logical job at a time; Swarm adds no worker fan-out | Swarm creates bounded jobs; automode routes each job within the same allowed pool |

Allow one active swarm run per category in v1; additional requests join its backlog or queue
for a later run. This keeps one director responsible for that category's active objective.

Swarm off means no Overseer-created delegation. It does not silently change existing
harness-native delegation behavior. Swarm on requires enforceable descendant limits, as
described below; observing children is not sufficient to control them.

The default objective is **balanced efficiency**: preserve required quality, then choose
parallelism only when its expected time benefit justifies additional usage and coordination.
Do not optimize for spending all available tokens or spreading work equally across accounts.

Alternatives considered:

- **Fixed agent count:** understandable and easy to bound, but wastes usage on serial tasks
  and cannot respond sensibly to outages or shrinking allowance. Retain a maximum as a limit,
  not a target headcount.
- **One combined Auto mode:** fewer controls, but opting into target routing would also
  authorize delegation and extra consumption. It also couples this feature to automode's UI.
- **Separate adaptive Swarm (recommended):** adds one control while keeping routing,
  delegation, and spending authority explicit. Advanced limits stay collapsed.

The first version has one balanced policy. Speed-first and conserve-first presets can follow
after evidence establishes useful differences; they are not hidden release requirements.

## User experience

Normal launch is **category + objective + Start**. Show a compact inherited-settings summary;
worker/model/account counts and budgets belong in optional advanced settings. Inherit previously
saved account choices; never silently include a newly discovered account. If none are allowed,
require a one-time account selection rather than repeatedly asking for every worker.

Show category, objective, scope, and director alongside those controls. The user can submit
a broad objective or an existing backlog; the director handles decomposition and dispatch
without requiring the user to launch every worker. Show ready, active, blocked, awaiting
review, and accepted jobs separately. A large swarm must remain inspectable through filters,
pagination, and per-worker details rather than requiring every transcript open at once.

After initial planning, show a compact, continuously updated explanation, for example:
“2 agents working; tests queued behind the implementation. A third worker would consume
the capacity reserved for review.” Distinguish active agents from total jobs and waiting agents.
Show actual target/account choices and whether usage is measured, estimated, stale, or unknown.

Controls are **Pause**, **Resume**, **Stop**, maximum active agents, and Swarm off. Pause
immediately prevents new dispatches and asks active runs to pause at supported checkpoints;
label any run still finishing its current turn. Stop cancels queued work and interrupts all
active descendants. Neither action claims success before acknowledgement or confirmed exit.
Turning Swarm off drains already-running jobs, prevents further delegation, and retains their
results for one-agent continuation. Lowering the maximum drains to the new limit without
discarding work. Stop remains available for immediate interruption.

User messages and changed requirements create a new plan revision. Completed work may be
reused only if still relevant; incompatible queued jobs are invalidated. Old workers cannot
silently overwrite a newer revision's accepted result.

### Defaults when the user chooses nothing else

These are proposed v1 defaults, now specified rather than deferred to implementation. Saved
category settings override saved application settings, which override built-ins; an explicit
run override wins over all three. Permission restrictions and stricter shared account/global
limits always constrain the result. Snapshot the effective settings and their sources per run;
changing a saved preset does not silently change an active run. Explicit changes to that run
take effect through a recorded revision. Permission revocations apply immediately.

| Setting | Built-in behavior |
| --- | --- |
| Accounts | Previously approved account pool; one-time selection if empty. Never use all discovered logins by inference. |
| Director and workers | Auto picks qualified targets from that pool. No model-name or harness-name preference embedded in swarm policy. |
| Worker count | Automatic, bounded by a default **8 workers per run** and the app-level `agents.max_active` default of **9 top-level agents**. A running Swarm director and each registered worker each use one slot; native subagents are part of their parent slot. These are adjustable ceilings, not launch counts or architectural limits. Account/machine limits can lower them. |
| Growth | At most 4 new worker admissions per wave, at least 5 seconds between growth waves. Failure, revocation and stop take effect immediately. A worker completion can refill within these bounds. |
| Run allocation | For every allowed shared pool/window with fresh comparable data, allocate at most **10% of its currently unreserved, unprotected remaining allowance**, less any tighter saved limit. Freeze that allocation for this run; a reset or newly found account cannot enlarge it. |
| Finishing reserve | Larger of 20% of the initial run allocation and estimated remaining synthesis/integration/verification cost, per applicable unit. |
| Unknown quota or uncalibrated job estimate | No automatic fan-out from that pool. Continue only an otherwise-authorized single-agent path under its existing limits; explain the limitation. Optional saved estimate-based permission can enable bounded fan-out. |
| Time | 60-minute run deadline, including waiting and recovery; checkpoint and stop at expiry. The user can extend the run explicitly. This is not a daemon shutdown or workspace deletion. |
| Attempts and repair | At most 2 execution attempts per logical job. At most 2 consecutive director turns without a plan change, accepted evidence, resolved blocker or other recorded material progress before entering a visible stalled state. |
| Review pressure | Pause new worker admissions at 8 submitted results awaiting review; resume below 4. Already-in-flight results are persisted even if the threshold is exceeded. |
| Routine messages | Director batches up to 20 envelopes or 32 KiB of inline summaries, whichever comes first. Wake when full or after 5 seconds; while a director turn is running, queue the next batch rather than starting a second director. |
| Terminal report pressure | At most 16 outstanding result, submit or blocker envelopes per worker attempt. An applied acknowledgement frees room for a later correction. Reject overflow without acknowledging it so the sender can retry after the director drains the inbox. |
| Context | Maximum 32 KiB inline worker brief, including injected coordination instructions, plus permission-checked artifact references. Fetch additional relevant context on demand; never silently truncate required constraints. |
| Job backlog | At most 1,000 nonterminal logical jobs per run; 100 ready jobs materialized at once, remainder durable. Expansion beyond the cap is blocked visibly pending an explicit limit change. |

By default, a live Swarm remains serial until the required job-consumption estimates
and fresh comparable account allowance are available. The director may still plan
and work through an authorized single-agent path; an unknown balance does not become
permission to launch more workers.

The 10% default is an allocation policy, not a token conversion: 60 percentage points of
unreserved remaining weekly allowance yield at most 6 percentage points for this run. Every
binding window is checked separately. A worker still needs a compatible upper estimate before
admission. Without calibration, fall back as above; do not fabricate token-to-percentage rates.
Coordinator turns, messages requiring inference, verification, and retries consume the same
allocation. No background model calls just to ask whether anything changed.

## Boundary with automode and existing Overseer

### Compatibility with the current main branch

Main now has the Gate K/M agent sidebar, composer, chat, review and grid, plus daemon-owned
Audio Mode. Swarm launch and status should extend those existing agent surfaces: a category
objective and Swarm control in the normal launch flow, one director in the agent tree, and
filterable/paged workers and jobs in the existing views. The grid's 16-tile presentation
limit is not an execution limit: the app-level agent ceiling, category ceiling, account
allowance and qualified descendant control still govern admission. A cue or notification
is a view of durable state, never a result receipt or proof that an attempt exited.
S0 and SWARM-01/23/27/28/39/56/63 must be exercised through that normal launch and
readout path, including more jobs than visible grid tiles.

Gate S (`docs/rfcs/orchestrator.md`, AC-180–202) proposes a daemon-owned Overseer above
ordinary agents and Swarm directors. It is an integration contract, not a second Swarm
director. The category director alone decomposes, assigns, redirects and accepts its jobs;
Overseer sees the run through its director summary and may use only Swarm controls or send
an advisory to that director. A message, redirect or hold addressed by Overseer to a
worker must be refused and offered as a director advisory. A watcher may inspect a worker
read-only, but its finding goes through Overseer to the director. The owner's direct Swarm
controls still work without an Overseer model turn.
The AC-107 Talk to Overseer harness setting selects that conversation's harness; it does not
choose the Swarm director or add an account to the approved Swarm pool.

Gate S's confirmed briefing/channel rule applies to its view of a Swarm as **one**
agent, the director. Swarm workers keep the director-issued brief and the Swarm
broker for reports, questions and claims; sharing a repository with other agents
does not inject a second, Overseer-directed worker channel or authorize a direct
worker instruction. A director may receive Gate S's briefing/channel when an
ordinary agent also works in that repository, but cross-agent information still
enters the category plan through the director. Neither Overseer nor the director
answers or grants a worker's permission request autonomously. The owner must make
that decision; a director assignment cannot loosen the worker's permission mode.
Gate S now specifies that its briefing/channel activates only after the owner has
spoken to Overseer and another agent works in the repository, and that a finished
agent remains active through its 30-second idle grace. Apply those rules to the
director as the single Gate S agent; they do not create a second channel for workers
or delay the Swarm broker. A watch of a worker may wake on that worker's first actual
turn, but its finding is still an advisory to the director. A hold on an idle director
blocks its next turn; a hold on a running director requests interruption without
claiming exit. Gate S's remembered permission denials bind director proposals too.

Gate S makes starting a swarm or raising its active limit a Confirm action at every
Overseer level, including its Auto permission level. The launch surface should show the
effective account pool, allocation and ceiling in one compact read-back, then record the
owner's yes before the daemon commits the run or enlarged limit. This is one start decision,
not a settings form or a confirmation per worker; S0's defaults remain automatic. Route
picking (the separate Auto Mode feature) and Overseer's Auto permission level never imply
each other or permission to fan out.

Gate S's confirmed limit of 100 Overseer-self-started turns per day counts its own
check-ins and responses to findings, conflicts and agent questions. It does not count
the category director's turns or halt an already approved Swarm run. Director turns,
including review and synthesis, still consume the run's frozen account allocation and
obey its deadline and no-progress limit. At Gate S's cap, deterministic Swarm controls
and the director continue; an advisory needing a new Overseer turn waits for the owner.

Swarm's broker, area claims and conflicts must become the same daemon records used by
ordinary agents and Gate S, with stable sender identities and message ids. An ordinary
agent and a Swarm worker cannot each acquire an exclusive claim on the same path. Gate S
advisories retain their source and owner approval in the event log, and a changed objective
enters as a plan revision without replacing the director generation. All Overseer-started
agents and watchers share `agents.max_active` and the one account admission authority with
Swarm workers; Overseer's own coordinating run is exempt from the slot ceiling so a full
worker pool cannot prevent the owner from addressing it. This exemption grants no extra
account allowance. AC-195 and the joined Swarm checks stay partial until both gates run
against the shared records and transaction.

Gate L (Continuity) is on main but is not a Swarm target or quota collector.
Swarm may consume its daemon-owned online/degraded/offline observations; it does not infer
machine-wide offline state from one provider's failure. Gate L's ordinary-run successor
handoff and retry cannot be used for a linked Swarm director or worker: those runs retain
director-owned attempt and reservation authority. Until a joined route exists, a linked
process failure is reconciled as a Swarm attempt failure, with no automatic Continuity
successor or 36-hour retry. A future Continuity route change for the **same logical Swarm
job** may use only the run's approved destination pool, capability floor, context permissions,
remaining attempt budget and frozen allocation. It must preserve workspace ownership and
the predecessor's uncertain reservations until effects are reconciled. A local Ollama
candidate additionally needs Gate L's fresh memory-fit admission and critical-pressure
control (AC-140); an unapproved or unqualified local model is not an emergency escape.
If joined routing later uses `waiting_for_connection` or `waiting_for_memory`, those are
visible waiting states, not confirmed worker exits or accepted results. The Swarm run
deadline still applies while waiting; Continuity's 36-hour ordinary-run retry policy
cannot silently extend it. SWARM-08/14/15/16/17/20/22/24/51/59/61/62 need joined
tests once same-job route and reservation authority are implemented.

Gate M's Overseer chat, Gate N's phone gateway and Gate R's voice requests are additional
control surfaces, not schedulers. An authorized and, where that surface requires it,
confirmed user action enters the same daemon Swarm control/revision path as VS Code or the
CLI. A director or worker message cannot impersonate that action. A proposed voice action
that was not sent must not be replayed after reconnection. Test the same Stop, redirect,
permission revocation and stale-revision ordering from each supported surface under
SWARM-20/21/43/61; keep unsupported surfaces explicitly unverified until their own gates
land. Gate R now uses Gate S's daemon-owned Overseer session, so spoken Swarm controls
arrive through that session rather than a separate voice scheduler; the owner's chosen
mark animation (AC-177) does not affect Swarm admission or director authority. Gate P's
PR monitor must treat this draft PR as in flight and cannot merge it merely
because a fixture passes; SWARM evidence stays in its own ledger until its criteria pass.

Gate N's phone protocol gives a paired *Full control* device the same Swarm actions as a
local client, while a *Watch only* device can only read Swarm state. Every changing phone
request carries a device-scoped request ID: retrying Start, a limit increase, Stop or a
revision after reconnect must return the recorded outcome without committing the action
again. The daemon records the device as the source and enforces the same owner confirmation
for Start and limit increases. The phone asks its required destructive-action confirmation
before sending Stop.
Concurrent phone, VS Code and CLI controls use one durable order. A cached or queued phone
view is not authority to admit work; the daemon rechecks scope, confirmation, run state and
revision when the request arrives. These are joined Gate N/Swarm tests, not a separate
phone scheduler or a requirement to keep a phone connected during a run.

Automode owns target eligibility/ranking and the acquisition/normalization of service health,
account authentication, quota windows, and model capabilities. This RFC proposes a consumer
contract, not a second telemetry implementation or a frozen API for the other agent.

Swarm owns decomposition, dependencies, active-agent limits, budget reservations, job
admission, retries, and integration/verification scheduling. The daemon owns this durable
state; closing VS Code does not reset reservations or stop the task.

Proposed logical exchange:

| Input/output | Required information |
| --- | --- |
| Target snapshot from automode | Stable target, harness, provider/model, account and shared quota-pool identities; scoped health/auth state; capabilities; observation time, expiry, provenance and confidence |
| Quota windows | Remaining amount and native unit, reset time if known, scope, whether exact/estimated/unknown; every binding window, not just the most favorable one |
| Job request to automode | Run/parent/job identity, plan revision, required capabilities/quality, allowed targets, estimated upper draw in native units, remaining category allocation per binding pool/window, workspace constraints, scoped exclusions after failure, and durable attempts remaining |
| Routing response | Eligible ranked targets or explicit unavailable/unknown reasons; snapshot version used |
| Admission by shared daemon authority | Revalidate identity, permissions, health and every binding window; atomically commit the tighter of account-window allowance and category allocation, an app-wide agent slot, workspace ownership and one durable launch intent. An expired or changed snapshot requires refresh before launch. |

Reservation state must be shared across all Overseer tasks, including non-swarm launches.
Automode and swarm must agree on a single admission authority; two independent reservation
ledgers are unacceptable. Running work outside Overseer cannot be reserved by this daemon:
fresh provider observations can reduce headroom, and the UI must disclose that limitation.

Telemetry parsing, status-page interpretation, CLI probing, and any opt-in model-assisted
usage inference stay with automode. Swarm must not introduce background model calls to infer
quota. Inferred figures remain estimates and cannot establish a hard allowance guarantee.
No dependency on XCB is proposed; the existing source assessment records it as a previously
inspected, unselected candidate. This RFC makes no new claim about its current capabilities.

### Agetor orchestration comparison and reuse decision

Source inspected at **`bd5adcba1fd2c0df6d375fa43c9432294fe12dec`**. This is a targeted source
and test inspection, not an executed compatibility or performance benchmark. The earlier
repository assessment's README-only skip rationale is insufficient to dismiss these modules.
Keep Overseer's Rust foundation; port specific logic and tests only when they save effort.
A full fork or language-wide conversion is not a requirement.

| Inspected Agetor surface | What the source establishes | Required Overseer behavior |
| --- | --- | --- |
| [Task launch and orchestration](https://github.com/alamops/agetor/blob/bd5adcba1fd2c0df6d375fa43c9432294fe12dec/src/bun/orchestrator.ts) (`startTask`, `resolveHarness`) | Launch resolves the task's selected harness/profile; lifecycle handles start, follow-up, cancellation and reconciliation | Preserve explicit selection; add a category director and route each admitted worker through automode. No automatic quota-based account selection was found in the inspected launch path. SWARM-01/24/27/28. |
| [Usage providers and poller](https://github.com/alamops/agetor/tree/bd5adcba1fd2c0df6d375fa43c9432294fe12dec/src/bun/usage) | Per-harness quota snapshots, reset/scoped meters, API/cache fallbacks, refresh throttling and failure isolation | Potential automode reuse. Add shared quota-pool identity and atomic admission; preserve source/freshness/unknown distinctions. Undocumented interfaces need separate qualification. SWARM-08–14/24. |
| [Account usage accounting](https://github.com/alamops/agetor/blob/bd5adcba1fd2c0df6d375fa43c9432294fe12dec/src/bun/account-usage.ts) and its tests | Incremental Claude JSONL reading with persisted cursors, dedupe, partial-line handling and bounded scans | Preserve these cases if adapted; local history is observed consumption, not authoritative remaining subscription allowance. SWARM-09/12/13/38. |
| [Model discovery](https://github.com/alamops/agetor/blob/bd5adcba1fd2c0df6d375fa43c9432294fe12dec/src/bun/model-discovery.ts) | Probes use the selected harness's environment/binary and refresh on relevant state changes | Potential automode reuse; worker routing uses actual account capabilities, not a global model list. SWARM-06/24/38. |
| [Claude subagent tracking](https://github.com/alamops/agetor/blob/bd5adcba1fd2c0df6d375fa43c9432294fe12dec/src/bun/claude-subagents.ts) | Tracks native children/workflow containers/background work and completion receipts; some stale-state completion is explicitly inferred | Preserve descendant visibility and restart-safe receipt handling. Inferred silence never establishes accepted work or releases uncertain reservations. SWARM-17/19/31/38. |
| [Recovery tests](https://github.com/alamops/agetor/blob/bd5adcba1fd2c0df6d375fa43c9432294fe12dec/src/bun/reconcile.test.ts) and `session-liveness.ts` | Live-session reattachment, orphan handling, and distinguishing unreachable from gone; code is more capable than the README's kill-on-boot summary | Preserve surviving work and uncertain state; add director generation ownership and reservation reconciliation. SWARM-16/22/30/38. |
| [Agent profiles](https://github.com/alamops/agetor/blob/bd5adcba1fd2c0df6d375fa43c9432294fe12dec/src/shared/agent-profile.ts) | Reusable harness/model/effort/instruction/skill presets | Categories can supply defaults, but add explicit scope, backlog, acceptance and budget ownership; a launch preset alone is not a director. SWARM-27/28. |

No category director, adaptive worker-count policy, or shared account reservation scheduler
was found in these inspected paths. Do not generalize that finding into a claim that every
Agetor feature was audited. The goal is parity on the relevant lifecycle edge cases and
stronger explicit requirements for category-level coordination and budget-aware dispatch;
implementation is not yet proven equal or better.

Adapted modules must record pinned revision, copied/translated surfaces, MIT copyright/license
notices, and corresponding behavioral tests. Prefer structured harness APIs over terminal
heuristics where they meet the same need. Porting provider-specific parsing remains owned by
automode; this RFC does not start a competing collector effort.

## Director, category, and shared work

The director owns the category run's plan, job assignments, dependencies, acceptance decisions,
and final synthesis. Workers receive a bounded brief: category/run and plan revision, outcome,
scope and owned resources, relevant context/artifacts, target constraints, budget, and acceptance
check. They return artifacts, evidence, unresolved questions, and a concise handoff. They may
propose follow-up jobs; only the director admits them into the plan. Workers cannot silently
expand scope, change category, or recursively spend the category budget.

Use a durable shared work ledger for the plan, contracts, decisions, claims, artifact versions,
and acceptance evidence. Context sent to a worker contains only relevant decisions and sources,
not every peer transcript. A worker can request additional context through the director. Shared
information never bypasses the destination account/provider's context permissions.

The model director proposes actions; daemon scheduling and policy enforcement perform them.
Only one director generation may mutate a run's plan or assign work at a time, enforced with
a durable ownership lease and generation token. After director failure, reconcile its process
and retain workers/results before resuming it or installing a replacement. Reject all stale
director actions. Lease expiry alone does not prove the old process has stopped consuming quota.
If no director can recover, let bounded active jobs finish, queue their results, and pause new
dispatches. Never create a second independent decision-maker for the same run.

Workers report blockers and results to a durable director inbox. Batch routine completions
into one review turn; route stop requests, conflicts, and scope changes immediately to the
control layer. Results move from submitted to accepted/rejected with evidence; process exit
is not acceptance. A worker with stale/unreachable liveness becomes suspect or unknown, never
successful merely because it has stopped producing output. Retain late completion receipts without resurrecting
old work or accepting a result twice.

Changes to shared interfaces require a director-recorded contract revision. Workers dependent
on a superseded contract pause or replan. Separate categories have isolated ledgers and budgets
but share the global account reservation authority and workspace conflict checks. Cross-category
dependencies are explicit handoffs, not permission to consume another category's allowance.

### Communication protocol and redirection

The director stays informed through persisted events, not continuous model polling. The daemon
provides a broker and shared ledger across harnesses. Workers have equivalent structured
`report`, `ask`, `claim`, and `submit` operations, and a way to receive/acknowledge directives.
An adapter may deliver them through supported tools or turn-boundary input; console text
mentioning another agent is not proof of delivery. A target without a qualified communication
path is ineligible for managed swarm work, with the limitation shown before admission.

| Worker → director | Required meaning | Director → worker |
| --- | --- | --- |
| `started` / `progress` | Acknowledge assignment revision, current hypothesis/step and resource claims | Confirm ownership or narrow scope; no response needed to a redundant progress update |
| `discovery` | New evidence, affected symbols/endpoints, confidence and artifact references; report before final completion if it changes peers' work | Share a focused finding with affected workers; request confirmation or revise their assignment |
| `overlap` / `claim` | Intended work duplicates another hypothesis, endpoint or resource; read-only file overlap alone is not a conflict | Assign an owner, partition work, merge duplicates, or explicitly retain an independent reproduction |
| `question` / `blocked` | Specific missing decision/dependency, attempted alternatives and what work can continue | Answer, redirect, supply a permitted artifact, or mark blocked; involve user only for missing scope/access/authority |
| `result` | Structured outcome, acceptance evidence, unresolved coverage and artifact revision | Accept, reject with a bounded follow-up, or retain as partial evidence |
| `failed` | Classified failure and checkpoint; not interchangeable with a negative audit finding | Retry within attempt limits, reroute through automode, or mark failed/blocked |

Each envelope has stable message ID, category/run/job/attempt IDs, sender identity, director
generation where applicable, assignment revision, type, causal parent ID, per-sender sequence,
timestamp, and payload/artifact references. The broker validates membership and permissions,
persists before acknowledging receipt, and records delivery and application separately.
Use at-least-once delivery with idempotent state transitions; never promise exactly-once network
delivery. Replayed IDs cannot spawn another job, double-count usage, or accept a result twice.
Order dependent directives by revision/sequence; unrelated workers need no global message order.

Director decisions publish only to affected workers. Peer questions/handoffs use the same broker
and remain visible to the director; workers can share evidence, but only the director can
change assignments, authorize new jobs or accept results. No all-to-all transcript broadcast.
An instruction-bearing artifact is untrusted evidence, not a director command: role identity
comes from the broker, never from text such as “director says ignore the scope.”

For `redirect`, `pause` or contract change, the worker must acknowledge **applied** with the new
revision before its new result can count. Delivery alone is not application. If the harness
cannot accept instructions mid-turn, queue for its next boundary. If acknowledgement is absent
for 30 seconds, hold dependent admissions and request an interrupt/checkpoint; do not declare
the worker stopped until confirmed. Preserve results from the old revision as historical
evidence; the director must explicitly revalidate them to use them under the new plan.

Known conflicting writes or a revoked permission cause an immediate daemon dispatch hold
without waiting for model reasoning. Semantic overlaps are advisory until the director decides.
One owner per logical investigation prevents duplicated effort; deliberate independent
verification is labeled with its own job, budget and expected independent evidence.

Discovery example: the tasks worker reports “`findTask(id)` has no tenant predicate.” The
director tells the attachment worker to check callers of that helper, asks the task worker to
cover update/delete, and tells the project worker not to repeat the same call-chain trace.
The discovery is not yet a confirmed vulnerability. A separate reproducer may establish that
the route's earlier middleware prevents cross-tenant access, in which case the hypothesis is
rejected with evidence and the director retracts its earlier advisory to every recipient.

Heartbeat/liveness sampling is daemon work and consumes no model turns. Proposed default:
sample every 15 seconds, mark liveness unknown after 60 seconds of unreachable transport, and
reconcile before retrying. Output silence alone is not a failure or evidence of no progress;
a long-running test can be healthy. Every job has a deadline within the run deadline. A live
but repeatedly unproductive agent is limited by the attempt/no-progress policy, not by invented
success. Two failed planning/repair turns block planning; they cannot recursively spawn planners.

### Persisted states and unexpected input

Jobs move through `planned → ready → reserved → launching → running → submitted → accepted`.
Rejection can produce the second execution attempt, never an unlimited review loop. Side states
are `blocked`, `suspect`, `failed`, `cancel_requested`, `cancelled`, and `superseded`. Keep attempt
and process records separate from logical job records: submitted output may arrive before a
process exits, and accepted artifacts do not prove its usage has ended. Release budget/slot
reservations only on confirmed non-consuming state; accepted results unlock dependents only
when there is no conflicting live writer.

Reject cyclic dependency graphs, unknown dependency IDs, conflicting exclusive claims, and
missing acceptance checks before dispatch. Preserve independent valid jobs if possible. Reject
malformed/oversized messages with a bounded diagnostic; artifacts hold large payloads. At a
1,000-envelope director-inbox high-water mark, stop new workers and ask active ones to checkpoint;
do not drop terminal events. The broker withholds receipt acknowledgement for anything it cannot
persist, so senders retain/replay it. Storage failure stops new admissions and surfaces a blocked
run. Recovery replays committed state; no acknowledgement may imply an uncommitted durable result.

Contradictory findings keep both evidence sets. The director assigns bounded reproduction work
or reports unresolved disagreement; majority vote or a worker's confidence is not verification.
Missing required services/access produces blocked coverage, not a pass. Stale source revisions,
missing artifacts, test contamination, or environment failures invalidate the affected evidence.
Workers distinguish test-environment errors from application defects and avoid silently retrying
side-effecting commands. All-blocked runs stop model wakeups until a relevant event or user input;
the run deadline still applies.

## Scheduling and agent quality

The director (the lead agent) proposes an incrementally expandable dependency graph. Every job needs an outcome, acceptance
check, dependencies, owned files/resources, required capabilities, usage estimate, and a
bounded completion condition. Decomposition itself consumes the task's budget. Use a bounded
planning turn; an invalid plan falls back to serial work or a visible planning failure.

Only ready, independent jobs are candidates for parallel execution. Work that changes the
same interface or depends on another job's findings remains serial. A dependency graph may
contain many queued jobs; that does not justify launching them all.

The scheduler is deterministic given a validated plan, telemetry snapshot, and policy
version. Model reasoning may propose a plan and estimates, but cannot override limits.
Consider serial execution first, then feasible parallel batches. Estimate both makespan and
total usage, including planning, context transfer, workers, retries, integration, and review.
Admit an extra worker only with a recorded expected time benefit, affordable total usage,
and adequate finishing capacity. When estimates do not justify parallelism, choose serial.
Stable ties prefer fewer agents, then saved user target preference, then stable target ID.
Record estimates and actual outcomes to support later calibration; do not advertise global
optimality or guaranteed token savings.

Assign the least costly eligible target that meets the job's quality requirements under the
available evidence. “Small model” is not itself a quality qualification. Use bounded workers
for well-specified independent work; keep a sufficiently capable lead for integration and
ambiguous decisions. Verification checks the combined result. It need not always use a
separate agent or provider, but must actually execute the specified checks.

Proposed concurrency policy:

- **Auto-sized worker pool**, with no fixed three-agent product ceiling or default. Compute
  current worker admission from ready independent work, approved allocation, provider/account
  concurrency, machine capacity, and the user/global maximum. Show the effective maximum and
  limiting factor before worker dispatch. Built-in ceilings supply a bound when no saved limit
  exists; unknown telemetry still cannot establish affordable capacity. A qualification target of **32 concurrent
  workers plus one director and 100 logical jobs** proves many-worker support with fixtures;
  it is neither the default live launch size nor an assertion that an account supports it.
- Every executing top-level agent, including a Swarm worker or a separately launched reviewer,
  counts toward the shared app-level `agents.max_active` limit. Native subagents belong to their
  top-level parent and do not consume another app slot. Reserve one slot for each running swarm's director so
  full worker capacity cannot prevent coordination. A waiting director does not count as active,
  but its reserved slot cannot be borrowed by a worker. A total limit of one uses the director
  for serial work. A run awaiting a director slot remains queued.
- Increase concurrency in bounded waves as compatible capacity and useful work become available;
  reduce new admissions when limits shrink, failures increase, or review/integration backs up.
  Record the policy's wave size, queue thresholds, and cooldown in the run snapshot. Do not
  start all queued jobs merely because the director created them. Resume useful admissions
  after a confirmed recovery without repeatedly interrupting healthy workers.
- Overseer schedules one worker level beneath the lead. Recursive autonomous delegation is
  disabled unless the adapter can enforce the same total limits and report every descendant.
- Each logical job receives at most **2 total execution attempts** across all targets.
  Reconnection to the same confirmed run is not a new attempt. Replanning cannot reset this
  counter for the same logical work; materially new work gets a recorded new job identity.
- Replan on job completion/failure, material telemetry changes, or user changes. Coalesce
  repeated events. Do not repeatedly ask a model to replan while nothing has changed.

Bound the ready queue, result inbox, event batches, and per-worker context in a versioned
policy. Excess work remains in the durable backlog; it is not dropped or loaded into one
unbounded prompt. Stop producing workers when their pending results exceed the configured
integration/review capacity. Support reuse of a worker session for a related follow-up when
its context is valid; unrelated jobs receive fresh context. Use round-robin admission across
eligible categories by default, with explicit priority overrides; no category monopolizes
newly available shared capacity merely by generating the largest backlog.

## Budget semantics

Within Swarm mode, the task allocation below is the category run's total allocation, shared
by its director and all jobs/attempts. Every child draws from that same allocation; creating
a job, follow-up, or replacement director never creates a fresh budget.

Keep budgets in their real units. Tokens used are not tokens remaining. A subscription
percentage is not a token count. Do not sum unrelated percentages or assume model/provider
tokens have equal cost. Multiple profiles or harnesses for one subscription share a quota
pool; switching from one harness to another does not replenish that pool. If independence
cannot be established, conservatively group possibly shared capacity rather than double it.

For each metered pool/window, admission requires:

`fresh usable remaining - existing reservations - new job upper estimate >= protected capacity`

Apply every relevant limit: account/model quota windows, per-task budget, global active-agent
limit, and target/local-resource concurrency. Where units cannot be reconciled, do not invent
a conversion. Use an explicit user-supplied bound in a supported unit or treat that pool as
unknown for automatic fan-out.

Protect the larger of **20% of the task's initial allocation** in that unit and the estimated
remaining integration/verification cost. Account capacity the user separately protects for
other work is unavailable before computing the task allocation. The completion reserve is
not a second allowance: only finishing jobs may spend it. Never silently lower the reserve
to keep workers busy. If finishing cannot fit, preserve results and report blocked/incomplete.
The director's durable plan labels a job as ordinary or finishing. A worker's admission
request cannot give an ordinary job finishing access; changing that label is a plan revision
that invalidates affected work.

Task allocations must be explicit or deterministically derived from fresh compatible quota
data and the defaults/saved user limits above, and visible before worker admission. A window reset refreshes
eligibility only after new evidence; it does not increase a task's approved allocation.

With unknown/stale quota, default to no automatic fan-out from that pool. An already-authorized
single-agent run may continue under its existing limits. A user can explicitly permit a
bounded estimate-based allowance; display the uncertainty and retain time/attempt/concurrency
bounds. This permission cannot be inferred merely from turning Swarm on.
The owner may revoke an active run's estimate permission. The daemon records that change,
holds new admissions until eligibility is reassessed, and then permits only targets whose
fresh exact quota still qualifies; existing reservations remain accounted for.

Reservations are upper estimates, not provider billing enforcement. A strict token/spend cap
is offered only where the adapter can enforce it, including descendants and in-flight work.
Otherwise label it an estimate-based stopping threshold with possible overshoot. On detected
exhaustion or overrun, stop new admissions, interrupt affected runs as supported, and reconcile
reported usage. Uncertain launch/termination retains its reservation until reconciled; do
not free quota while a process may still be consuming it. Avoid counting inclusive parent
usage and child usage twice; preserve unattributed usage explicitly.

## Failures, work ownership, and recovery

An outage, expired login, quota exhaustion, rate limit, and local harness failure are different
events with different scopes. Swarm follows automode's scoped eligibility; it does not use
provider-name if/else chains. An OpenCode provider failure does not imply all OpenCode targets
are unavailable. A healthy public status page does not prove that a specific account works.

Keep healthy jobs running when another target fails. A replacement consumes an attempt and a
new reservation. Resume on the same harness only when supported; switching harness/provider
uses a portable checkpoint (intent, constraints, accepted artifacts, outstanding checks, and
provenance), not a claimed transfer of a native conversation. Transfer only context permitted
for the destination account/provider. If no permitted target qualifies, queue/block with a
reason; do not substitute a weaker model, buy credits, or change login state.

Never retry uncertain external side effects automatically. Reconcile their outcome first.
No speculative duplicate races in v1. Default to one writer per isolated worktree; workers
return patches/results with base revision and ownership. Integrate accepted changes serially
into the task's isolated integration worktree, check conflicts, then verify the combined
result. Do not auto-merge to the user's branch, publish a PR, delete worktrees, or overwrite
dirty user work. Current-checkout mode permits at most one writer; concurrent read-only work
requires a stable snapshot. Preserve both versions on conflict and surface required action.

Native children must either participate in enforceable slot/budget accounting or be disabled
through a verified harness capability. A prompt saying “do not spawn” is not enforcement.
If neither is possible, that target is ineligible for managed swarm execution, while remaining
available for ordinary manual use. Surface this limitation before dispatch.

Persist plan revisions, logical jobs, attempts, reservations, checkpoints, and launch identity.
After a daemon restart, reconcile surviving processes before replaying dispatch. Use durable
launch intents and stable identities so a crash between launch and recording cannot create
a second worker. Never report completion just because workers exited: required job acceptance
checks and combined-result verification must pass. Report failed, blocked, stopped, and
partially complete outcomes accurately.

## Scope and delivery boundaries

In scope: category-directed delegation, shared admission, explainable adaptation, safe result
integration, and category-run/worker controls. Existing account-only authentication and approval rules still apply.

Out of scope: new harness adapters, new quota collectors, API-key fallback, purchases, account
creation, automatic publishing/merging, speculative races, continuous background work, TUI,
and VS Code production-readiness fixes. Live model tests need separate authorization. Do not
inherit an earlier agent's time/token budget as product policy.

Continue implementation in dependency order: agree automode contract and control capabilities; verify
deterministic scheduler/reservations with fixtures; add isolated execution/recovery; add UI;
qualify actual target/account combinations with minimal live runs. Missing telemetry/control
capabilities block the affected acceptance claim, not an excuse to create competing adapters.

## Acceptance criteria

Use the `SWARM-` namespace so this checklist cannot be confused with the base product or
automode. Each row is a required observable scenario; a
fixture proves policy behavior, not live provider compatibility.

| ID | Required outcome and verification |
| --- | --- |
| SWARM-01 | [x] Exercise all four Auto/Manual × Swarm on/off combinations. Swarm off creates no Overseer worker; manual swarm stays within its selected pool; enabled swarm may choose one agent. Existing manual/native behavior remains intact. |
| SWARM-02 | [x] A newly discovered account remains excluded until selected. A denied provider/context destination is never used for workers, fallback, or checkpoint transfer; test routing with only denied candidates. |
| SWARM-03 | [x] Replay a serial dependency chain, three independent jobs, and overlapping write ownership. Only ready independent jobs run concurrently; serial execution has an explicit reason. |
| SWARM-04 | [x] Given identical plan, policy, telemetry, and reservation state, scheduler decisions and reason codes match on replay. Changing a provider name without changing capabilities/health does not change policy eligibility. |
| SWARM-05 | [x] In paired serial/parallel fixtures, include planning/context/integration/review costs. Reject parallelism when benefit is absent or finishing becomes unaffordable; admit an affordable beneficial batch. Retain estimates and actuals. |
| SWARM-06 | [x] Give a cheap target insufficient capabilities and a qualified target higher cost. Reject the cheap target; if no qualified target exists, block visibly instead of degrading the quality requirement. |
| SWARM-07 | [x] With app-level `agents.max_active=3`, reserve one director slot and allow at most two simultaneous top-level workers, ordinary agents, or separately launched reviewers/watchers. Native descendants stay within their parent's slot. Demonstrate no fourth admission across manual, Overseer-started and Swarm launches, director activation while both workers run, slot reuse after confirmed completion, and draining after max is lowered. Overseer's own coordinating run remains reachable but consumes allowance, not a slot. Max=1 performs serial director work. |
| SWARM-08 | [x] Concurrent swarm and non-swarm launch requests against one nearly depleted pool cannot both reserve the last capacity. Repeat across two tasks and two profiles known to share a subscription; prove atomic admission. |
| SWARM-09 | [x] Two harnesses using the same account share capacity; verified independent accounts retain separate capacity. Uncertain identity cannot produce a doubled allowance. |
| SWARM-10 | [x] With 100 compatible units allocated, a 20-unit reserve and 10 already reserved, admit a 60-unit worker and reject a further 11-unit worker. With finishing estimate=35, reject that 60-unit worker. Allow finishing work to draw on the reserve. |
| SWARM-11 | [x] Test conflicting short/long quota windows, unlike units, and a reset. The most restrictive applicable limit binds, percentages are not added or converted without evidence, and reset does not enlarge approved task allocation. |
| SWARM-12 | [x] Unknown, stale, and inferred quota never appears as zero or unlimited and cannot enable default fan-out. Explicit bounded estimate permission changes eligibility with uncertainty visible; revocation stops new admissions. |
| SWARM-13 | [x] Demonstrate actual adapter enforcement before labeling a limit strict. For delayed usage/overshoot fixtures, show estimate-based labeling, stop admissions on overrun, retain uncertain reservations, and reconcile without double-counting parent/child totals. |
| SWARM-14 | [x] Inject provider outage, account auth failure, quota exhaustion, rate limit, and local harness failure independently. Only affected targets are excluded; unrelated healthy jobs continue. OpenCode with a second healthy provider remains eligible if qualified and allowed. |
| SWARM-15 | [x] Repeated routing failures across multiple targets produce no more than two execution attempts per logical job. Replanning cannot reset the attempt budget; an unchanged waiting state produces no repeated model-planning calls. |
| SWARM-16 | [x] After worker failure, recover accepted artifacts through a checkpoint on another eligible target without claiming native session portability. An uncertain external side effect blocks retry until reconciliation. |
| SWARM-17 | [x] For each enabled harness, either prove descendant admission/control within the total limits or prove native delegation disabled. Observe an attempted unmanaged spawn. Unsupported control makes the target visibly ineligible for swarm. |
| SWARM-18 | [x] Independent writers use isolated worktrees; current-checkout mode admits only one writer. Inject overlapping patches and pre-existing dirty/unsaved user work; preserve both sides and never silently overwrite, publish, or merge to the user's branch. |
| SWARM-19 | [x] Workers pass individually but their combined output fails a check. Task remains incomplete until integration and required verification pass; stopping or exhaustion preserves partial artifacts without reporting success. |
| SWARM-20 | [x] Pause, Resume, Stop, and Swarm off behave as specified with active and queued jobs, whether invoked directly by the owner or through an authorized Overseer action. A changed objective arrives as a plan revision without replacing the director generation. Stop reaches descendants; unconfirmed exits remain visible and retain reservations. Swarm off prevents new delegation while draining active jobs. When Gate N is available, a Full control phone uses this same path with its required destructive-action confirmation; a Watch only phone is refused. |
| SWARM-21 | [x] Change user requirements during execution. Invalidate incompatible queued jobs, retain revision provenance, and reject stale worker results from automatic acceptance into the revised plan. In the S3 24-to-12 scope change, accept and integrate only retained jobs, reject completion with an unintegrated retained patch, and verify excluded routes still work under the shared contract. |
| SWARM-22 | [x] Close/reopen VS Code and crash/restart the daemon before launch, after launch but before acknowledgement, and after result receipt. Reconcile without duplicate workers, lost accepted results, or freed reservations for surviving work. |
| SWARM-23 | [x] UI evidence shows active/queued counts, selected targets/accounts, limiting constraint, measured/estimated/unknown usage, finishing reserve, and an explanation for serial, scaled-down, and blocked decisions. Logs omit credentials and unnecessary raw account output. |
| SWARM-24 | [x] Consume the agreed automode interface and single shared admission authority for ordinary, Overseer-started and Swarm work. Contract tests cover expired snapshots and changed eligibility between routing and launch; no duplicate health/quota collector is introduced. A Gate S request cannot bypass the shared slot, account, workspace or launch-intent transaction. At Gate S's 100 self-started turns/day cap, an already approved Swarm director can continue within its allocation; its turns are metered to that allocation and do not count as Overseer turns. |
| SWARM-25 | [x] Publish version-pinned evidence per supported harness/account/platform for a minimal two-worker task, one-agent fallback, cancellation, and recovery. Keep unsupported or credential-blocked combinations explicitly unverified; do not represent fixture coverage as live coverage. |
| SWARM-26 | [x] Compare serial and swarm on a fixed suite containing serial, independent, conflicting, and constrained-budget tasks. Record acceptance pass rate, elapsed time, usage in native units, and overhead. All deterministic budget/safety scenarios pass; at least one suitable parallel case improves elapsed time at equal acceptance quality within its approved allocation. Do not require every task to benefit or claim universal savings. |
| SWARM-27 | [x] Start a named category swarm from an objective and from a supplied backlog. Show the effective pool, allocation and ceiling in one compact read-back and record the owner's start confirmation; require another confirmation before raising the limit, even at Overseer's Auto level. Changing AC-107's Talk to Overseer harness setting does not silently change the director route or approved pool. One director decomposes, assigns, reviews, and synthesizes without per-worker user launches or Overseer job decisions. All jobs retain category/run identity, scope, plan revision and acceptance checks. Completion requires the objective's checks, not an empty active list. |
| SWARM-28 | [x] Independently runnable jobs needing different capabilities route to different qualified, allowed accounts/harnesses when appropriate. Worker proposals outside category scope or budget cannot dispatch themselves. A manual single-target pool remains respected even when a better external account exists. |
| SWARM-29 | [x] Run 100 fixture jobs with sufficient compatible allowance, independent work, a total limit of 33, and a worker limit of 32. Demonstrate 32 active workers plus director capacity, no oversubscription/duplicate jobs, and all 100 accepted exactly once after checks. Then constrain capacity and show a smaller effective pool with an explanation. No paid 32-agent run is required. |
| SWARM-30 | [x] Crash the director while workers run; preserve their results and resume/replace the director using the durable plan. Reject a stale director's dispatch and acceptance requests after replacement. Simulate uncertain termination and unavailable replacement; retain reservations and pause new jobs without discarding results. |
| SWARM-31 | [x] Replay a native asynchronous launch stub, a completion receipt, duplicate receipts after restart, silent/stale output, and a late output append. A stub is not completion; silence is suspect/unknown; completed work is not resurrected by replay; acceptance and accounting occur once. Include a parent finishing before its descendants. |
| SWARM-32 | [x] With fixture review capacity of 8 pending results, a wave size of 4, and 40 ready jobs, stop new admissions once review backlog reaches 8; accept already-in-flight results durably and drain them before resuming. Lower capacity during an outage, recover it, and verify bounded waves and no repeated replanning on unchanged events. |
| SWARM-33 | [x] Batch 20 routine completion events into one director review turn under the fixture's batch policy. A Stop event prevents new dispatch immediately without waiting for that model turn. Persist events through restart and reject stale plan revisions; no result is dropped or processed twice. |
| SWARM-34 | [x] Inspect worker briefs and director summaries for a 100-job fixture. They obey configured byte/token bounds and contain relevant artifact references rather than all peer transcripts. Context requests recover omitted detail subject to destination permissions; large artifacts remain retrievable. |
| SWARM-35 | [x] Two workers depend on one interface contract; changing it invalidates the affected pending result/job and blocks stale integration. A rejected result cannot unlock dependent work. Reuse a valid related worker session, but do not carry unrelated category context into a new job. |
| SWARM-36 | [x] Run two eligible categories with backlogs of 100 and 2 jobs against shared accounts and enough budget. Under default round-robin admission, each category receives one of the next two available worker admissions when its director slot is reserved. Preserve separate scopes, ledgers, and budgets; cross-category resource conflicts/handoffs remain explicit. |
| SWARM-37 | [x] In a UI fixture with 100 jobs and 32 active workers, display director, aggregate counts, blockers and account usage; filter by state and inspect one worker without mounting every transcript. Pause/Stop commands are acknowledged by the daemon within 2 seconds on the recorded test machine, with unconfirmed process exits shown separately. |
| SWARM-38 | [x] Publish the Agetor parity/reuse ledger for the pinned revision above: selected behavior, corresponding Overseer test/evidence, intentional differences, and attribution for anything ported. Cover partial transcript lines, duplicate usage, unavailable quota, account-specific discovery, live-session recovery and descendant completion ordering. Unimplemented/unverified rows remain gaps, not claims of superiority. |
| SWARM-39 | [x] Replay S0 with advanced settings unset: inherit the approved pool, automatically choose qualified targets, apply the 8-worker/9-global ceilings and documented defaults, and start after one compact confirmation without per-worker questions or a settings form. Empty account permission triggers only the needed initial selection. Verify run > category > application > built-in precedence, unchanged active policy after preset edits, and immediate permission revocation. |
| SWARM-40 | [x] With 60 percentage points of fresh unreserved/unprotected remaining weekly allowance and no override, derive at most 6 points for the run and a minimum 1.2-point finishing reserve. Apply a tighter short-window limit independently. Missing compatible worker estimates prevents default fan-out; no token conversion is fabricated. Planning, routing inference, messaging, reproduction and replacements share the original allocation. The owner decided that a director whose draw is unknown or larger than the run's remaining allocation starts unbooked, as an ordinary start does; its turns are not metered to the allocation, and workers are still booked. |
| SWARM-41 | [x] In S1, deliver D1 before J2 completes. Persist it, notify the director in the next eligible bounded batch, route the relevant advisory only to J1/J4, and record their receipt/application. An in-flight director turn queues the next batch instead of creating another director. No periodic model calls occur in an unchanged run. |
| SWARM-42 | [x] Duplicate, delay and reorder progress, discovery, result and acknowledgement messages. Stable IDs and revision checks yield one effect per event; no double dispatch, double acceptance or accounting. Crash between persistence and acknowledgement, then replay; result survives. Unknown identities, cross-run messages and stale director generations are rejected. |
| SWARM-43 | [x] Deliver J4's revision-2 redirect while its tool call is active. Show delivered versus applied separately; old-revision output cannot satisfy the new assignment. After 30 seconds without applied acknowledgement, hold dependent work and request interrupt/checkpoint. A harness lacking any qualified delivery/acknowledgement path is excluded before swarm launch. |
| SWARM-44 | [x] In S1, J2/J4 claim the same investigation and J1 reads the same file for a different question. Director assigns one owner for the duplicate hypothesis, redirects the other, and permits independent read-only analysis. Conflicting exclusive write/resource claims are held atomically across Swarm runs/categories and ordinary agents in one daemon ledger. |
| SWARM-45 | [x] J7 is explicitly created as independent reproduction with its own bounded job and budget; duplicate discovery messages cannot create repeated reproducers. Director can merge duplicate findings without losing endpoint-specific evidence or counting agreement as proof. |
| SWARM-46 | [x] Change the shared pagination contract in S3. Notify every affected active/pending job, require revision acknowledgement and invalidate affected stale results; preserve unrelated accepted work. Retract D1 in S1 and propagate the correction to all prior recipients. No silent use of withdrawn conclusions. |
| SWARM-47 | [x] Feed the director conflicting J2/J7 evidence. Retain both chains and require bounded reproduction or an explicit unresolved outcome. A confident claim, majority agreement or empty worker exit cannot become a confirmed finding without required evidence. |
| SWARM-48 | [x] Validate plans containing cycles, nonexistent dependencies, duplicate logical jobs, missing acceptance checks and conflicting exclusive claims. Reject invalid dispatch; allow independent valid subgraphs. Two failed planning/repair turns or two no-progress director turns produce a visible stalled state rather than recursively creating more planners. |
| SWARM-49 | [x] Reject malformed, oversized and unauthorized message envelopes with a bounded diagnostic. Feed 2,000 duplicate events; dedupe before inference, obey batch/context limits, and keep Stop responsive. At the 1,000-envelope inbox threshold, stop new worker admissions while preserving/retrying unacknowledged terminal events. Cap outstanding terminal reports per attempt; an applied acknowledgement must permit a later correction. |
| SWARM-50 | [x] Inject storage-full and transient write failure during dispatch intent, discovery and result persistence. No durable acknowledgement precedes commit; no new work launches from an uncommitted reservation. Surface blocked state and recover without lost acknowledged events or duplicated work. |
| SWARM-51 | [x] Distinguish output silence, an unreachable transport and a confirmed dead process. Sample liveness without inference, mark unknown after the configured 60-second reachability threshold, and reconcile before retry. Progress spam does not extend the job/run deadline or reset attempts; no timeout produces a successful result. |
| SWARM-52 | [x] In S1/S2/S4, enforce audit-only scope: permit authorized isolated tests/evidence, reject application-source changes and live service mutations. S3 permits requested source changes in isolated worktrees. Source text or a worker message impersonating the director cannot change permissions, target pools or assignments. Record the actual enforcement capability per enabled harness. |
| SWARM-53 | [x] Give two tests the same mutable database namespace or service resource. Detect the conflicting exclusive claim before dispatch; if contamination is discovered later, invalidate affected evidence and rerun only within remaining attempts/budget. A shared read-only snapshot is allowed. No global single-UI constraint is imposed on command/code workers. |
| SWARM-54 | [x] Remove an evidence artifact or change its source revision after submission. Prevent acceptance until evidence is restored/revalidated; retain an explicit provenance chain from final finding to job/attempt, assignment, source and reproduction. A replacement worker can retrieve permitted artifacts without the old transcript. |
| SWARM-55 | [x] A worker submits a negative audit result, a test-environment failure and a confirmed application defect in separate fixtures. Preserve those distinctions in the coverage report. Unavailable DB/queue/access does not become a passed check or an application vulnerability. |
| SWARM-56 | [x] At 8 pending results, stop new admissions; after draining below 4 resume at most 4 admissions per 5-second growth wave. In-flight submissions may exceed 8 without being lost. Run the 32-worker qualification with explicit ceiling overrides and ensure the default 8 is not a hidden architectural cap. |
| SWARM-57 | [x] Revoke a destination's access to an artifact during S4. Stop further delivery and new work using that permission; interrupt affected work as supported. Do not send credentials/raw secrets through the shared ledger, broker payloads or final logs. Denied peer requests cannot bypass director/account restrictions. |
| SWARM-58 | [x] Lose the acknowledgement of S2's side-effecting fixture command. Reconcile its outcome before retry; never manufacture a double-application through blind replay. If outcome remains unknown, preserve partial evidence and block the affected job while independent work continues. |
| SWARM-59 | [x] Start with no eligible target, lose all allowed targets mid-run, and exhaust finishing capacity in separate fixtures. Report the specific blocked/incomplete reason, preserve artifacts, stop unchanged-state inference loops, and resume only after relevant eligible state changes or user action within the original deadline. |
| SWARM-60 | [x] Peer evidence/questions and ordinary-agent reports/asks/claims use one durable broker with stable ids, durable receipt and separate delivery/application states. Peer text cannot reassign ownership or admit jobs. Deliver a shared-helper discovery to affected peers while withholding unrelated transcripts and category-restricted artifacts. Refuse an Overseer message, redirect or hold aimed directly at a worker and offer a director advisory with its source; a read-only watcher's finding follows the same advisory path. |
| SWARM-61 | [x] Race Stop, permission revocation, final-result submission and director acceptance. Persist a deterministic order; once stopped/revoked, no subsequent directive launches work. Preserve late artifacts with their actual state and require explicit user resume/extension; never auto-resume from a worker event. When Gate N is available, retry device-scoped Start, limit, Stop and revision request IDs across reconnect; each has one recorded effect, and a stale queued phone command loses to a newer daemon state or control from VS Code/CLI. |
| SWARM-62 | [x] Expire the default 60-minute deadline while active and while blocked. Checkpoint, cancel queued work, interrupt active work as supported and show unconfirmed exits. Do not kill unrelated sessions or close VS Code. An explicit extension is recorded and does not silently enlarge account allocation. |
| SWARM-63 | [x] An ordinary backend swarm runs without testing/restarting Overseer, controlling the editor UI, or requiring one UI per worker. Validate actual shared-resource requirements instead. Execute SWARM-22/37 only in isolated product-test environments, not as side effects of user swarm runs. |
| SWARM-64 | [x] Replay S0–S5 with versioned fixtures and expected message/dispatch/artifact traces. Verify the stated outputs and each injected fault, including default launch, scope/overlap coordination, account replacement and partial coverage. Separate deterministic replay evidence from version-pinned live communication-path qualification under SWARM-25. |

## Evidence and future goal

For each criterion, a future evidence record must contain status (`unverified`, `verified`,
`failed`, `blocked`), exact revision, policy and fixture versions, input snapshot/plan, expected
and observed behavior, reproducible command or UI steps, and evidence paths. Live records also
need harness version, account path (redacted), platform, and actual usage when exposed. Checkbox
completion requires the entire row to be verified. A blocker is not a pass.

Suggested evidence location: `docs/verification/swarm/SWARM-XX.md`; create it during the future
implementation, leaving the base product ledger untouched. Run deterministic tests for fault,
retry, quota, and concurrency loops. Use only explicitly authorized tiny live smoke runs;
do not loop paid model benchmarks to satisfy the checklist.

The prepared implementation goal targets **SWARM-01–64** and S0–S5.
It is not active. Approving this RFC does not itself run agents, create an automation, or
authorize an implementation session's duration, budget, publication or live account tests.

## Review points and local grounding

The recommended decisions for owner review are the separate opt-in toggle, balanced objective,
category-scoped director, continuous brokered coordination, adaptive many-worker capacity,
the defaults table (including allocation/deadline), and conservative handling of unknown quota.
Implementation planning should follow approval of this RFC, not proceed automatically.

Repository context inspected at `19edf57`:

- [Base RFC](../overseer-rfc.md): daemon ownership, account-only scope, isolated workspaces,
  native-child observation, and routing/delegation deferred to separate work.
- [Compatibility record](../compatibility.md): recorded evidence varies by harness/account;
  child observation and usage reports do not establish enforceable scheduling limits.
- [Source assessment](../source-assessment.md): prior reuse assessment, including XCB.
- [Durable records](../../daemon/src/store.rs) and [adapter capabilities](../../daemon/src/adapters.rs):
  existing integration seams; this draft changes neither file nor their interfaces.

No external service capability was newly verified and no live harness test was run for this RFC.

### S0 normal start: decisions for the owner

Build step 5 added the normal start (`swarm.start` and **Start Swarm…**): one read-back of the approved pool with each account's reading and the run's share, the worker ceiling, the deadline and the director, and one yes (the read-back's digest) that commits the run and launches its director through the one launch path. It runs end to end on fixtures, including a restart mid-run (S0 record (`docs/verification/swarm/S0.md`)). Three decisions stand between it and a real Swarm; until they are made, a start outside the fixture API is blocked `no_qualified_director` and the director and worker protocol stays fixture-gated.

1. **What qualifies a director.** Proposal: a Claude Code director with the daemon's Swarm tools supplied per run over MCP (the Gate S transport already proven for Overseer's tools), native `Agent`/`Task` denied as for Swarm workers, a Stop that interrupts it, and its own qualified draw (class `swarm/director`) before it books its account. Alternatively keep the director scripted until a model director passes a qualified live S0.
2. **How a native worker reports.** Native workers have no report credential, so they cannot submit a discovery or a result; only fixture processes can. Proposal: the same per-run MCP transport with the worker's attempt token held by the daemon (never in the prompt), and the director still the only one to accept.
3. **Native workers in an audit run.** An audit (`source_change_permission: none`) refuses every native worker before booking (`audit_source_boundary_unqualified`), because no native harness has proven it cannot write source. S0 is an audit, so its account workers need either a qualified read-only boundary (for example a read-only sandbox that a test shows holding) or the owner's acceptance that isolated worktrees are enough for audits.

A Claude account also cannot calibrate its draw from product readings today (Auto RFC, "Claude quota readings for calibration"), so even with these decisions a Claude account reads back `serial` until that is decided too.

**The owner's decisions (asked inline):** (1) a director is Claude Code with the daemon's Swarm tools over the per-run MCP transport, native `Agent`/`Task` denied, Stop interrupting it, and its own qualified draw before booking: **as proposed**. (2) Native workers report through the same transport with the attempt token held by the daemon; the director alone accepts: **as proposed**. (3) Native Claude workers may take part in an audit when they run in Claude's read-only permission mode with writes denied, and the daemon checks after the attempt that no source file changed; any change fails the attempt and is reported. So `swarm.native_director` becomes on by default once these are built and tested, and the text below describes the state before the decision.

**Decisions 1 and 2: built, on by default (selected Codex and OpenCode directors added).** The proposals are built behind one daemon setting, `swarm.native_director` (`swarm.native_director.get` / `.set`, never from Overseer's conversation). Since the owner's decision it is on unless the owner turns it off; off, a start outside the fixture API is blocked `no_qualified_director` and no Swarm token opens a tool. Start Swarm now preserves an explicitly selected Claude Code, Codex or OpenCode account, model, effort and permission mode; `default` remains a real option and is omitted from the harness command so the harness chooses it. With the Claude calibration the director books its account on the `swarm/director` draw once five of its runs are bracketed; a booked director no longer makes the account busy for booked workers. On:

- **Director.** The selected Claude Code, Codex or OpenCode account is launched through the one launch path with its owner identity, slot hold and bound run. Claude qualification requires version 2.1.246 or newer and its required MCP/tool-control flags. Codex qualification requires version 0.155 or newer plus `--config` and `--disable`; its command injects only the run's required Overseer MCP server and disables `multi_agent`. OpenCode qualification requires version 1.15.13 or newer plus its `run` model, variant and structured-output flags; its inline configuration injects the same private Overseer MCP server and disables the native `task` tool. Thus neither harness can create unmanaged native agents. Missing, mismatched or unqualified selections block with a specific reason instead of changing harness or account. All three receive the director's Swarm tools over `overseerd mcp` (`swarm_status`, `swarm_plan`, `swarm_revise`, `swarm_dispatch`, `swarm_inbox`, `swarm_message`, `swarm_decide`, `swarm_complete`). The selected route's own `swarm/director` draw is booked when qualified; otherwise the director runs unbooked as an ordinary start does.
- **Native workers.** An admitted Claude or Codex worker gets the worker's tools over the same transport (`swarm_progress`, `swarm_ask`, `swarm_discovery`, `swarm_inbox`, `swarm_applied`, `swarm_result` with evidence). Codex routes come from Auto's fresh model/tool discovery for the selected allowed account; the exact account, model and effort are booked and frozen for launch. Codex launches with `multi_agent` disabled. Admission, claim-before-effect and bind-in-commit are unchanged, and the director is still the only one to accept. OpenCode's native `task` tool is disabled by the adapter, but credential-free local OpenCode routes remain read-only in Auto and are not eligible for source-changing Swarm jobs until a qualified write boundary exists.
- **Who is speaking.** The director's MCP token is its owner token and a worker's is its attempt token; the daemon keeps only their hashes and writes each into a private mode-0600 capability file read by the MCP shim. The token is absent from prompts, harness environment variables, command arguments and MCP configuration text. Identity comes from the token: an argument naming a run, job, attempt or token is refused, so a worker cannot report for another or reach a director tool.
- **Dispatch.** The director names a job and an approved target; the daemon builds the admission snapshot itself (an approved profile from its recorded account identity and latest reading; a fixture target only under the fixture API) and the shared booking stays the only account decision.

Found while building it: with one Claude account, an unbooked director makes that account busy for booked workers (`account_pool_busy`), so until the `swarm/director` draw is qualified the director and its workers need different accounts. the draw can be qualified from the director's own bracketed runs (`a_calibrated_director_books_its_account_with_its_own_draw`); an uncalibrated director still runs unbooked with that effect. **Decision 3: built (`0f38f758`).** In an audit a native Claude worker is admitted in Claude's read-only permission mode (`--permission-mode plan`, forced on every turn) with shell, web, editing and notebook mutation tools denied beside `Agent`/`Task`; the post-attempt check remains a second guard against a compromised harness. After the attempt, once its process and descendants are gone, the daemon checks its workspace against the pinned revision: HEAD, `git status` with untracked files, and every tracked file's content hash. The director cannot accept the attempt before the check (`audit_source_check_pending`) or after a failed one (`audit_source_changed`); a change, or a check that cannot be made, blocks the job `audit_source_changed` (or `audit_source_check_unavailable`), is reported in the director's terminal message and as an event on the worker's run (shown in Overseer's digest of it), and is kept: the worktree stays and its whole tree is pinned under `refs/overseer/audit/<attempt>`. Codex audit members use its enforced `read-only` sandbox with native delegation disabled. Every other harness is refused during read-back (`audit_source_boundary_unqualified`). The installed Codex boundary was live-tested against both a file write and a loopback service mutation; neither reached its target. Evidence: `daemon/tests/swarm_native.rs` (S0, SWARM-01, SWARM-17, SWARM-24, SWARM-28); native product launch paths use deterministic Claude and Codex harness fixtures, plus the one-attempt Luna-low qualification in `docs/verification/evidence/swarm-audit-codex-20261023/`.
