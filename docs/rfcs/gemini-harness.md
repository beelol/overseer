# RFC: Gemini as a harness

Status: (a) built. Criteria AC-338 to AC-344 in the main RFC. The daemon part is in its
own pull request. The picker entry is a separate UI pull request waiting for the owner's look, and a
Gemini-only API-key account is a draft pull request for the owner to decide (decision 1 below).
Add account does not offer Gemini: the list has OpenAI, Anthropic, Google (Antigravity) and Local
models, so a Gemini account is added only through the daemon (`account.create`, provider `google`).

## As built

The adapter follows Gemini CLI's own ACP code (`packages/cli/src/acp` in google-gemini/gemini-cli,
0.71), not only its docs:

- `overseerd gemini-bridge` starts `gemini --acp --approval-mode <mode> [--model M]`, sends
  `initialize` (no file-system or terminal capability), `session/new` or `session/load`,
  `session/set_mode`, then `session/prompt`. Gemini's approval mode ids are `default`, `autoEdit`,
  `plan` and `yolo`; the bridge never sends `yolo`, and refuses `--yolo`, `--approval-mode`, `--acp`
  and the prompt and resume flags from extra arguments and mods.
- **Folder trust.** Gemini keeps a folder it does not trust in `default`. When it refuses
  `autoEdit` or `plan`, the bridge sets `default`, which is stricter, and says so. Overseer then
  answers only what the task's mode allows (Accept edits still covers edits).
- **Auto** runs as `autoEdit`. The daemon's own answers follow the same rule: on Gemini, Auto and
  Overseer's level Auto cover only what Accept edits covers, so commands still reach the owner.
- **Requests.** Every `session/request_permission` is a Needs you item, with Allow, Deny, and
  Always when Gemini offers "Allow for this session". Gemini's `ask_user` question arrives the same
  way, with Allow and Reject only. ACP has no field for a typed answer, so the owner answers
  yes or no. `auth_required` (-32000) ends the turn with "needs sign-in" and the steps. Requests
  Overseer does not offer (`fs/*`, `terminal/*`) are refused at once and said in the agent's chat.
- **Limits.** A 429 or RESOURCE_EXHAUSTED that names a quota is a usage limit, and a plain 429 is a
  rate limit. Token usage comes from the prompt result, and the context window from `usage_update`.
- **Accounts.** A Gemini profile gets `GEMINI_CLI_HOME`, `GEMINI_FORCE_FILE_STORAGE=true` (file
  token store, not the shared keychain) and its own `CLOUDSDK_CONFIG` (Vertex credentials), all
  under the profile folder. Its sign-in status is read from Gemini's own `settings.json`, from
  whether its sign-in file exists, and from the active address in `google_accounts.json`. Overseer
  never reads a credential. Signing out removes only those two sign-in files. A Gemini task must name
  a Gemini account: there is no "Mac's default login" for Gemini.
- **Continuity.** The owner can move a run to Gemini (`run.handoff` to `google`) or from it. A target
  is only an account the task may use, and a mode is never loosened: Auto leaving Gemini goes on as
  Accept edits. Continuity moves work to Gemini by itself only when the owner lists `google` in the
  provider order, because a Vertex AI account is paid per use.
- **Mods.** `gemini` is in the hooks' harness list. `add_args` (checked against the forbidden flags)
  and `set_env` reach Gemini, turn text goes ahead of the message, and tool results, edits and
  permission requests are observed like on the other transports.

## What the owner asked for

Run agents on Gemini, using the owner's subscription where that is possible, not only API keys. The
harness needs a machine-readable protocol, permission requests Overseer can answer, and resumable
sessions.

## Facts (checked)

| | Gemini CLI (`gemini`) | Antigravity CLI (`agy`) | OpenCode + Google provider |
| --- | --- | --- | --- |
| Consumer subscription (free, Google AI Pro, Ultra) | **Stopped 2026-06-18.** "Login with Google" no longer serves individual, Pro or Ultra tiers; Google points those users to Antigravity. | Yes. Pro and Ultra quotas refresh every 5 hours up to a weekly cap, shared with the Antigravity app. | Only through community OAuth plugins (`opencode-gemini-auth`, `opencode-antigravity-auth`). Google's FAQ names OpenCode as a forbidden third-party client. |
| Other ways to sign in | Gemini Code Assist Standard or Enterprise (unchanged; no new purchases, renewals end 2027), paid Gemini API keys, Vertex AI (ADC, service account or Cloud API key). | Gemini Enterprise accounts (admin enables), Workspace pay-as-you-go. API-key use is not documented. | Gemini API key or Vertex. |
| Third-party driver allowed on a consumer plan? | Not applicable (no consumer plan). | **No, per the official FAQ:** wrapping `agy` "inside third-party coding agents or applications ... is not supported under consumer plans", third-party access "is a violation of our Terms of Service" and can lead to suspension. Google recommends a Gemini Enterprise or AI Studio API key for third-party agents. One forum reply said the opposite; later posts point out it conflicts with the FAQ and got no answer. | No (same FAQ). |
| Protocol | `gemini --acp`: Agent Client Protocol (JSON-RPC over stdio). Also `-p --output-format stream-json` (init, message, tool_use, tool_result, error, result). | `agy -p --output-format stream-json` (init, step_update, result with token usage); `--input-format stream-json` keeps one process for many turns. An ACP server (`agy_acp_server`) is listed in Zed's registry; its auth and permission behaviour are undocumented. | `opencode serve` (already a harness). |
| Permission requests Overseer can answer | **Yes.** ACP `session/request_permission` reaches the client with the tool call and its options. | **No** in headless: approvals it cannot get are soft-denied (run continues, exit 0, a stderr notice); `control_request` is refused (exit 2). Only pre-approved rules or `--dangerously-skip-permissions`. | Yes (existing bridge). |
| Approval modes | `default`, `auto_edit`, `plan`, `yolo`; switchable live with `session/set_mode`. | `default`, `auto` (risky actions still need an approval it cannot get headless), skip-permissions. | OpenCode's own. |
| Resume, interrupt, model | ACP `session/load`, `session/cancel`, `--model` and `unstable_setSessionModel`. | `--conversation <id>`, `--continue`; `--model`, `--effort`. | Existing. |
| Isolated login per profile | `GEMINI_CLI_HOME` moves `~/.gemini` (verify on the installed version). | Settings in `~/.gemini/antigravity-cli/`; no documented relocation variable. | `XDG_DATA_HOME` (existing). |
| Licence | Apache-2.0, open source. Google says it is "pouring our energy" into Antigravity, and the docs say Gemini CLI is not tuned for the newest model. | Closed. | Open source; plugins are third-party. |

## Decision

**Build (a): Gemini CLI as its own harness, `gemini`, driven over ACP (`gemini --acp`).**

- It is the only Gemini route whose protocol meets Overseer's bar: a real permission request
  Overseer answers, live mode changes, resume, cancel and live model choice, all in one documented
  protocol.
- It is the only Gemini route Google allows a third-party app to drive.
- Subscription use is possible only for an **organisation** subscription: a Gemini Code Assist
  Standard or Enterprise seat, through "Sign in with Google" with a Cloud project. Otherwise the
  account is a paid Gemini API key or Vertex.

**(b) Antigravity is the only way to use a personal Pro or Ultra subscription, and Google's terms
forbid Overseer from driving it.** It also cannot pass permission requests back headless, so Ask
first and Accept edits could not work: a request would be silently denied. It is left below as a
draft for the owner to pick, not built.

**(c) OpenCode + Google** brings nothing (a) lacks. Its subscription route is the plugins Google
names as a ToS violation, and its API-key route is the same as (a)'s.

## Design for (a)

- **Harness id** `gemini`, provider `google`. One long-lived `gemini --acp`
  process per run; Overseer is the ACP client. It does not advertise ACP file-system or terminal
  capabilities, so Gemini reads and writes the worktree itself, as the other harnesses do.
- **Modes** (set with `session/set_mode` at start and whenever the run's mode changes; Gemini
  takes a mode change mid-turn, like Claude):

  | Overseer | Gemini | Note |
  | --- | --- | --- |
  | Ask first | `default` | |
  | Accept edits | `auto_edit` | |
  | Auto | `auto_edit` | Gemini has no classifier-based Auto, so Auto runs as Accept edits, which is stricter. The task shows "Auto (runs as Accept edits on Gemini)". |
  | Plan | `plan` | |
  | bypass | never | `yolo` and `--yolo` are refused in the adapter and in `check_turn_options`. |

  A task that names no mode starts in Overseer's default (the Overseer chat's select, Auto until
  changed), as on every harness (AC-328), and keeps it with the task: Auto runs as `auto_edit`.
  Only a run with no mode kept (one started before this) runs in the bridge's `default`, and a
  move off it carries Ask first.

- **Events into the run model:** `session/update` notifications (agent message and thought chunks,
  tool calls and their updates, plans) map to the run's events the way Claude's stream does.
- **Needs you (as in #653):** every `session/request_permission` becomes a native pending request
  (a new `Protocol::Acp` in `adapters/native_requests.rs`). The owner's answer picks one of the
  offered option ids (allow once, allow always, reject), and the daemon answers the JSON-RPC call.
  `stall.rs` treats an open request as waiting, not stalled. An `auth_required` error from
  `session/new` or `session/prompt` becomes a "Needs you: sign in to Gemini" item with the sign-in
  steps below; Overseer never runs the sign-in itself. Gemini's questions to the user arrive as
  assistant text or a permission request; the fixture covers both, and the real wire is checked
  once the owner has a signed-in dev profile.
- **Resume:** the ACP session id is stored as the run's harness session; later turns and restarts
  use `session/load`. **Interrupt:** `session/cancel`, then a signal if the turn does not stop.
- **Usage and limits:** token usage from the prompt result where Gemini reports it. A 429 or
  `RESOURCE_EXHAUSTED` becomes a usage limit on the account (as Codex and Claude limits do), so Auto
  and failover move on within the task's allowed accounts. Code Assist quotas are daily requests
  per seat.
- **Model:** `--model` at launch; `unstable_setSessionModel` for a change within a run.
- **Accounts:** a Gemini profile has its own `GEMINI_CLI_HOME` under the profile folder, so its
  login is never the owner's `~/.gemini` and never copied from it. Profiles sit in account groups
  like any other account (compatible with PR #603: the provider is just another entry). API keys
  and Vertex variables are never passed through the daemon's environment (`ENV_ALLOW` stays as
  is); the owner enters them in Gemini's own prompt inside that profile, or in the profile's
  `.gemini/.env`, which Overseer does not read.
- **Continuity:** a task may move to or from Gemini only if a Gemini account is in its allowed set,
  and its mode is never loosened (Auto moving to Gemini runs as Accept edits; nothing maps to
  `yolo`).
- **Mods:** add `gemini` to `HARNESSES` in `mods/hooks.rs`. The preface goes ahead of the turn's
  text (no system-prompt channel over ACP); tool hooks run on `session/update` tool calls and on
  permission requests.
- **Pickers:** Gemini joins New Agent and the harness pickers, greyed out with the reason when the
  CLI is missing or no Gemini account is signed in. Screenshots in Dark and Light from a hidden test
  build, and the owner's sign-off, before that part merges.
- **Tests:** a fixture ACP agent in `fixtures/gemini-acp/` (launch, streaming, a permission request,
  a question, `session/load`, a 429 limit, an `auth_required` sign-in); daemon tests; one standalone
  scenario. No paid turns.

## Draft (b), for the owner to choose instead or as well: Antigravity `agy`

**Superseded.** Google's [terms](https://antigravity.google/terms) now allow calling the unmodified `agy` from another
harness ([antigravity-terms](../harnesses/antigravity-terms.md)), and Overseer has an `antigravity`
harness. The table above and this draft record what Google's pages said before.

Only if the owner accepts the risk to their Google account, or Google confirms in writing that
Overseer may drive `agy` on a consumer plan.

- Launch `agy -p --input-format stream-json --output-format stream-json --conversation <id>`, one
  process per run; events from `step_update` and `result` (with token usage).
- Ask first and Accept edits cannot be honoured: denied requests never reach Overseer. Only Auto
  (`--mode auto`; risky actions are silently denied) would be offered, with every denial from
  stderr shown to the owner after the turn.
- Login is the one in `~/.gemini/antigravity-cli/`; with no documented way to relocate it, profiles
  would need a separate `HOME`, which may not work.

## Sign-in steps for the owner (AC-344)

Only in an Overseer Dev instance, never production. Overseer never types a credential and never
copies your logins. Everything stays in the account's own folder inside that dev instance.

1. In a checkout with the Gemini harness, run `just dev`. "Overseer Dev ! NAME" opens with its own
   daemon, data and login vault.
2. If `gemini --version` says it is not found, run `npm install -g @google/gemini-cli`.
3. In Overseer Dev, open the agent picker and choose **Gemini → Add account…**, then
   **Google / Gemini**. Give it a name (for example "Work Gemini") and choose **Sign In**. A terminal
   named "Sign in: Work Gemini" runs Gemini CLI in that account's own folder.
4. Pick the method:
   - **Work Gemini Code Assist Standard or Enterprise seat.** First name the Cloud project that holds
     the licence. In Gemini's prompt type
     `!printf 'GOOGLE_CLOUD_PROJECT=YOUR-PROJECT\n' >> "$GEMINI_CLI_HOME/.gemini/.env"`, then `/quit`,
     then choose **Sign In** again. Choose **Sign in with Google** and finish in the browser with the
     work account.
   - **Vertex AI.** This is paid per use on that project. In Gemini's prompt type
     `!gcloud auth application-default login`, which saves to this account's own gcloud folder, not
     yours. Then type
     `!printf 'GOOGLE_CLOUD_PROJECT=YOUR-PROJECT\nGOOGLE_CLOUD_LOCATION=us-central1\nGOOGLE_GENAI_USE_VERTEXAI=true\n' >> "$GEMINI_CLI_HOME/.gemini/.env"`,
     then `/quit`, choose **Sign In** again, and choose **Vertex AI**.
5. Type `/quit`. The account shows as signed in, with its address shortened.
6. Check it: start a Gemini task in **Ask first** with "create hello.txt that says hi". **Needs you**
   shows the edit with its diff. Choose **Allow**, and the task completes. Then send a follow-up
   ("now add a second line"). It continues the same Gemini session.
7. When you are done, quit Overseer Dev (its daemon stops with it). `scripts/dev clean --name NAME`
   removes the instance, its data and the account folder.

A personal Google AI Pro or Ultra plan cannot be used here: Google serves it only in its own
Antigravity apps (see Facts). If the repository you test in has its own `.env`, Gemini reads that
file instead of the account's `.gemini/.env`, so test in a repository without one.

## Decisions for the owner

1. **API keys.** Overseer has so far refused API-key accounts (Devin is listed as unavailable for
   that reason). Without a Code Assist seat, Gemini works only with a paid API key or Vertex.
   Options: allow a key account for Gemini only, entered in Gemini's own prompt and never seen by
   Overseer; or Code Assist and Vertex only. *Recommendation:* allow it for Gemini only.
2. **Personal subscription via Antigravity.** Options: don't build (b); build (b) behind an
   off-by-default switch saying what the risk is; or ask Google for written permission first.
   *Recommendation:* don't build it now; ask Google first if the subscription matters.
3. **Auto on Gemini.** Options: run as Accept edits and say so (above); or hide Auto for Gemini.
   *Recommendation:* run as Accept edits and say so. It never loosens, and Continuity stays simple.

## Sources

- Gemini CLI headless and ACP docs: geminicli.com/docs/cli/headless, geminicli.com/docs/cli/acp-mode,
  geminicli.com/docs/get-started/authentication
- Gemini CLI to Antigravity CLI transition (2026-05-19): developers.googleblog.com/en/an-important-update-transitioning-gemini-cli-to-antigravity-cli/
- Gemini Code Assist FAQ and deprecations: developers.google.com/gemini-code-assist/resources/faqs,
  docs.cloud.google.com/gemini/docs/deprecations/features
- Antigravity FAQ and headless docs: antigravity.google/docs/faq, antigravity.google/docs/cli/headless
- Forum threads on driving `agy` from other tools: discuss.ai.google.dev (topics 186246, 181088, 187241)
