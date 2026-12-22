# Recorded accounts

What four accounts (two groups, Codex and Claude Code) say, played back by
`fixtures/fake-harness/recorded-account.js` for the account groups matrix
(`daemon/tests/account_groups_matrix.rs`). Each folder: `identity.json` (the sign-in and plan
reads), `<harness>/turn-N.jsonl` (a conversation's turns, played in order and round again),
`limit.jsonl` (its usage-limit answer) and `signed-out.jsonl` (its signed-out answer).

The turns, plans and signed-out answers were recorded live, in an isolated dev
instance with its own vault (four short "Reply OK" turns per account, gpt-5.6-luna low or Haiku
low). `python3 fixtures/recorded-accounts/record.py <captures>` turns such captures into these files:
emails, tokens, account, user, request, message, session and thread ids, UUIDs, timestamps, paths
and ray ids are replaced, Claude Code's list of installed agents, skills and plugins is dropped,
and reset times are kept as offsets so they are always in the future. Nothing here identifies an
owner.

## The usage-limit answers (`limit.jsonl`, `limit.app-server.jsonl`)

A real usage limit cannot be reached cheaply, so these are not recordings: each is the exact shape
the pinned harness prints on a usage limit, read from its own source, around the account's own
recorded lines. Reset times are offsets (`{{RESET:+N}}` epoch seconds; `{{RESET_CLAUDE:+N}}` and
`{{RESET_CODEX:+N}}` the same instant in each harness's own words, formatted by
`fixtures/fake-harness/recorded-account.js` exactly as the harness formats it). The offsets for
Claude Code are the account's own recorded window resets; for Codex (whose `exec --json` prints no
meter) they are chosen, one inside a day and one beyond it, so both of its reset forms are played.

### Codex 0.165.0-alpha.1.2 (`codex/limit.jsonl`, `codex exec --json`)

openai/codex tag `rust-v0.165.0-alpha.1.2`, commit `720fec862a608ae1e5878d1eecb04fb93192e93c`:

- The text is `UsageLimitReachedError`'s `Display`, `codex-rs/protocol/src/error.rs` lines 727-834.
  Both accounts' plans (`pro`, `prolite`) take the `Pro | ProLite | ProMax` branch (lines 814-819):
  `You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or
  try again at <reset>.` Note the curly apostrophe (U+2019). The reset is
  `format_retry_timestamp` (lines 854-865, with `retry_suffix_after_or` lines 845-852): `%-I:%M %p` in local time on the same day, else
  `%b %-d<st|nd|rd|th>, %Y %-I:%M %p`. Without a `resets_at` the end is `or try again later.`
- It is built from the server's 429 `usage_limit_reached` body (`codex-rs/codex-api/src/api_bridge.rs`
  lines 191-223; the websocket transport maps its wrapped error to the same 429,
  `codex-rs/codex-api/src/endpoint/responses_websocket.rs` lines 622-660), is never retried
  (`codex-rs/core/src/session/turn.rs` lines 1827-1833), and becomes one `ErrorEvent`
  (`error.rs` lines 539-551, `codex-rs/core/src/tasks/mod.rs` line 676), which the app server turns
  into a `TurnError` with `additional_details: None` (`bespoke_event_handling.rs` lines 1054-1059).
- `exec --json` prints it as `{"type":"error","message":…}` then
  `{"type":"turn.failed","error":{"message":…}}` with the same words
  (`codex-rs/exec/src/event_processor_with_jsonl_output.rs` lines 447-457 and 535-556;
  `codex-rs/app-server/src/bespoke_event_handling.rs` lines 1045-1066 and 1667-1692).
- The other usage-limit words (another model's limit, workspace credits, spend caps, promo,
  Plus/Team/Free/Enterprise plans, `Quota exceeded…`) are in `daemon/src/adapters.rs`'s
  `every_codex_usage_limit_line_is_quota`.
- Codex 0.162.1 (the CLI on the Mac when the turns were recorded) prints the same words for these
  plans: its `Display` differs only in adding no `Sci`/`SciPlus` plans to the Team branch.
- Codex 0.174.0 (the pin since 0.165.0-alpha.1.2; openai/codex tag `rust-v0.174.0`, commit
  `2d42293d1d32079068f1e4ed8aa70fdbf146ec01`; npm `@openai/codex@0.174.0-darwin-arm64`, integrity
  `sha512-ie0JZzv1LN9jfbD8qNHYFSFNKdcaupfzHyxlXEyIpmyImAOq3Hf5Gj0FvQybgPIj7whAbypDM7Ym8ykf2AVANA==`) builds the
  same lines: `UsageLimitReachedError`'s `Display` and `format_retry_timestamp` are unchanged, the app
  server's `TurnError` and `ErrorNotification` keep their fields (its handler now builds the `TurnError`
  with `TurnError::from`, `app-server-protocol/src/protocol/v2/thread_data.rs` lines 463-473, the same
  fields), and `exec --json`'s error and `turn.failed` lines changed only in a type's name. One
  difference in what the source says above: 0.174 no longer maps every spend cap to
  `usageLimitExceeded`; an API key's, project's or organization's spend limit has its own value
  (`fixtures/harness-errors/README.md`). The recorded turns themselves are still the 0.165 recording.
- Codex 0.177.4 (tag `rust-v0.177.4`, commit `50c90d2e9294930c2a5ee77eb106498f1e2a096e`) builds the same
  limit lines: its `Display` differs only in adding three workspace plans to the Team branch.
- Codex 0.179.0 (the pin now; tag `rust-v0.179.0`, commit `def35dcf1e9d26e96d542cbe87d9db15d088cb6b`) builds the
  same limit lines. A gateway spend limit is no longer one of them: it has its own value,
  `gatewaySpendLimitExceeded` (`fixtures/harness-errors/README.md`).

`codex/limit.app-server.jsonl` is the same limit on the app server (Overseer's Ask first and Accept
edits modes): an `error` notification, then `turn/completed` with the turn `failed`. Its `error` is
`TurnError` (`codex-rs/app-server-protocol/src/protocol/v2/thread_data.rs` lines 426-437) with
`codexErrorInfo: "usageLimitExceeded"` (`v2/shared.rs` line 79; `error.rs` lines 497-505 map every
usage limit, spend cap and depleted credit to it). Left out, because their values for such a turn
cannot be read from source: the failed `turn`'s other fields (`rootTurnId`, `items`, `itemsView`,
`startedAt`, `completedAt`, `durationMs`).

### Claude Code 2.1.311 (`claude/limit.jsonl`, `-p --output-format stream-json`)

The npm package `@anthropic-ai/claude-code-darwin-arm64@2.1.311` (integrity
`sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==`,
the pin in `daemon/harness-pins.json`); its `claude` binary carries its bundled JS as text. The
functions named below are the minified names in that build:

- On a 429 with the subscription headers, `cVo` turns the error into an assistant message
  `zs({content, error: "rate_limit", apiError: "usage_limit_reached", apiErrorParams:
  {rate_limit_info}})` when the text passes `O_i` (its own list of limit prefixes, `hQr`, and the
  `Tos` pattern). The text is `Ft` → `Ht` → `M()`: `You've hit your <window> · resets <reset>`,
  the window from `xce` (`five_hour` "session limit", `seven_day` "weekly limit", "Opus limit",
  "Sonnet limit", "Fable limit"); "limit" or "usage limit" when the server names no window; a
  ` · progress saved` suffix only behind the remote flag `tengu_vellum_anchor` (off by default, its
  live value unknown). The reset is `tk(resetsAt, true)` → `NA()`: `5pm`, `5:30pm` within a day,
  else `Dec 2, 5pm` (with the year when it differs), then ` (<this Mac's zone>)`.
- The stream-json line (`Fge` with `dn`): the synthetic message (`model: "<synthetic>"`,
  `stop_reason: "stop_sequence"`), then `error`, `is_api_error_message: true`,
  `api_error: "usage_limit_reached"`, `api_error_params: {rate_limit_info: FHr(…)}`. The SDK schema
  documents `usage_limit_reached` as "the request was refused by the account's own usage limit".
  The envelope around it is the account's own recorded signed-out answer (same synthetic shape).
- The `result` (the engine's terminal result): `subtype: "success"`, `is_error: true`,
  `terminal_reason: "api_error"`, `api_error_status: null`, `api_error: "usage_limit_reached"`,
  `result` the same words.
- The `rate_limit_event` (`RPs`/`FHr`, emitted when `extractQuotaStatusFromError` changes the
  status): `status: "rejected"`, the window and reset, and the account's recorded overage fields.
  Not determinable from source, so left out: its `unifiedWindows` (the 429's per-window utilization
  headers), and whether it comes before or after the assistant line (here: before).
- Personal Claude (Pro) is on its five-hour window, Work Claude (Max) on its seven-day window, as
  their recorded meters were, so both reset forms are played.
- Characters are written as the harness writes them (`·` as UTF-8; the recorded lines above went
  through `record.py`, which escapes it as `\u00b7`; both are the same JSON).

OpenCode is local-models only, so it has no account usage limits.

Antigravity (agy 1.5.21) types no usage limit or reset (`daemon/src/antigravity.rs`), so none is played:
in the Continuity order tests (`daemon/tests/continuity_order.rs`, AC-315) it is only the agent a
limit moves to.

## A login whose refresh fails mid-turn (`personal-claude/claude/oauth-expired.jsonl`)

Overseer's chat on a Claude Code account whose stored login could no longer be refreshed (production
build 96c4f5cae): `auth status` still read it as signed in, and each turn ended at once.
The `system` `status`, `assistant` (`error: "authentication_failed"`, `is_api_error_message: true`)
and `result` (`is_error: true`, `terminal_reason: "api_error"`) lines are that run's own output,
copied line for line from its run log with only the session id, UUIDs, the message id and the
timestamp replaced as `record.py` replaces them; the `init` line is this account's own recorded one.
Claude Code exited with code 1. `fixtures/fake-harness/recorded-account.js` plays it in the
`oauth-expired` mode.


## The text-fallback answer (`personal-chatgpt/codex/text-fallback.app-server.jsonl`)

What the pinned Codex app server (0.165.0-alpha.1.2, gpt-5.6-luna) sent for an
Overseer chat turn whose model was not shown Overseer's tools (they were deferred, see
`daemon/src/overseer/mod.rs` `CODEX_TOOLS_UP_FRONT`): the `item/started` and `item/completed` of
its agent message and the `turn/completed`, copied from that run's output. The reply asks for a run
id and ends with an empty `overseer-actions` block. Redacted: thread, turn and item ids are
`{{SESSION}}`/`{{TURN}}`, timestamps are 0, the repository name and PR number are replaced
("parser", 4821), and a first line a private Mod asked for is left out. Nothing else is changed.
`fixtures/fake-harness/recorded-account.js` plays it when a turn's model is to call a tool it is
not shown.
