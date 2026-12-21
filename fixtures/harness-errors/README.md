# Harness failure replies (typed-only classification)

One file per failure case of `limit-research` for each harness Overseer classifies by
typed fields only (no word matching): `codex-app-server/` (Codex
`rust-v0.165.0-alpha.1.2`, commit `720fec862a608ae1e5878d1eecb04fb93192e93c`, JSON-RPC as
`codex app-server` sends it) and `claude/` (Claude Code 2.1.311 `-p --output-format stream-json`,
npm `@anthropic-ai/claude-code-darwin-arm64@2.1.311`, integrity
`sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==`).
The Codex pin moved to 0.174.0 (openai/codex `rust-v0.174.0`, commit
`2d42293d1d32079068f1e4ed8aa70fdbf146ec01`; npm `@openai/codex@0.174.0-darwin-arm64`, integrity
`sha512-ie0JZzv1LN9jfbD8qNHYFSFNKdcaupfzHyxlXEyIpmyImAOq3Hf5Gj0FvQybgPIj7whAbypDM7Ym8ykf2AVANA==`). Its
schema, as `codex app-server generate-json-schema` writes it, keeps `ErrorNotification`'s and `TurnError`'s
fields; the usage-limit, quota and overload texts are unchanged in its source, and the app server now builds
the `TurnError` with `TurnError::from(ErrorEvent)`, the same fields the 0.165 handler built by hand. What 0.174
adds is new `CodexErrorInfo` values; the API spend limits among them are a new form of
`codex-app-server/spend_cap_or_credits.jsonl` (lines 10 to 15, cited there). Every other Codex line is what
0.174 builds too, so its 0.165 references stand.
The pin moved to 0.177.4 (openai/codex `rust-v0.177.4`, commit `50c90d2e9294930c2a5ee77eb106498f1e2a096e`; npm
`@openai/codex@0.177.4-darwin-arm64`, integrity `sha512-3oTLmYi96o82dAFaxdxj0k1csY1Jw4if54aIrYUB1rE5UWNPv/mLzCQW9R4HjsVkuAOn4PUltYc41IJMDBh/9Q==`).
Its schema has the same `CodexErrorInfo`, `TurnError` and `ErrorNotification` as 0.174.0, and the limit
texts are unchanged in its source (three more workspace plans join the Team wording), so every line stands.
The pin is now 0.179.0 (openai/codex `rust-v0.179.0`, commit `def35dcf1e9d26e96d542cbe87d9db15d088cb6b`; npm
`@openai/codex@0.179.0-darwin-arm64`, integrity `sha512-JOzMa/uSwC1HH4qnyNtWF9Mr5cwjF1ZEyC+JlahIja13aBw8K1rEKdSJhYSUddG2aprUwlaIPHAtjs8QSQjnMg==`).
Its schema adds one `CodexErrorInfo` value, `gatewaySpendLimitExceeded`: a 429 `usage_limit_reached` whose code
is `spend_limit_reached`, which 0.177.4 sent as `usageLimitExceeded`. `spend_cap_or_credits.jsonl` lines 16 and 17
are that limit as the real 0.179.0 app server sent it, recorded by `record-codex-gateway-limit.py` (a localhost
mock answering every model request with that 429; empty `CODEX_HOME`, no login). Every other line stands.

`cases.json` names each file and what every line is: `error:<class>` (the class Overseer reads from
the line's typed fields), `retry:<HTTP status|null>` (the harness's own retry notice; the turn goes
on), `meter` (a usage reading), `none`. `daemon/src/adapters.rs`
`every_researched_failure_case_is_classified_by_its_typed_fields` plays them;
`every_failure_case_has_a_fixture_for_both_harnesses` fails when a case lacks one.

How the lines were made: nothing here was produced by a model turn. The fields, their names, order
and values are those the pinned source builds (the references below); the Claude Code envelopes
(the synthetic assistant message, the result frame, the init frame) are the repo's live recording (`fixtures/recorded-accounts/personal-claude/claude/signed-out.jsonl`), with only the
fields the source sets for each failure changed. Server-supplied text the source passes through
unchanged (a response body, a cf-ray, a request id, a connection error's text) is `redacted`; the
classification never reads text. Codex's failed `turn` carries only `id`, `status` and `error`
here: its other fields' values for such a turn cannot be read from source (as in
`fixtures/recorded-accounts/README.md`). Thread `thr-1`, turn `turn-1`, session `s-1`; numbers
(percentages, resets, delays) are examples.

## `codex-app-server/plan_usage_limit.jsonl` — plan usage limit (5-hour or weekly window)

Typed signal: error.codexErrorInfo == "usageLimitExceeded" on the error notification (willRetry false) and on turn/completed (turn.status "failed"). The limit's own numbers arrive just before it in account/rateLimits/updated: rateLimits.rateLimitReachedType, primary/secondary.usedPercent and .resetsAt (epoch seconds). The reset the server named for this refusal (error.resets_at) is not a typed field anywhere: it exists only inside the message text.

Source:
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/api_bridge.rs#L191-L223
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/api_bridge.rs#L191-L223
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/api_bridge.rs#L344-L357
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/api_bridge.rs#L280-L285
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/rate_limits.rs#L57-L102
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/rate_limits.rs#L181-L193
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/endpoint/responses_websocket.rs#L649-L701
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/endpoint/responses_websocket.rs#L1122-L1137
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L418-L470
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/core/src/session/turn.rs#L1822-L1835
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/model-provider-info/src/lib.rs#L459-L465
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/core/src/session/mod.rs#L5340-L5347
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/core/src/session/mod.rs#L5374-L5381
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server/src/bespoke_event_handling.rs#L1639-L1665
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L497-L537
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/core/src/session/turn.rs#L903-L919
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L539-L555
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server/src/bespoke_event_handling.rs#L1045-L1068
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server/src/bespoke_event_handling.rs#L1676-L1692
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server/src/bespoke_event_handling.rs#L1561-L1590
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server-protocol/src/protocol/v2/shared.rs#L73-L129
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server-protocol/src/protocol/v2/thread_data.rs#L425-L437
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server-protocol/src/protocol/v2/notification.rs#L59-L69
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server-protocol/src/protocol/v2/account.rs#L655-L683
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server-protocol/src/protocol/v2/account.rs#L704-L713
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server-protocol/src/protocol/v2/account.rs#L755-L764
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L727-L834
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L845-L865
- fixtures/recorded-accounts/personal-chatgpt/codex/limit.app-server.jsonl line 1 (not a recording: built from source by the repo)

## `codex-app-server/spend_cap_or_credits.jsonl` — spend cap or credits depleted

Typed signal: codexErrorInfo == "usageLimitExceeded" for every form. Which kind it is is typed only for form 1, in account/rateLimits/updated → rateLimits.rateLimitReachedType (snake_case values: rate_limit_reached, workspace_owner_credits_depleted, workspace_member_credits_depleted, workspace_owner_usage_limit_reached, workspace_member_usage_limit_reached). Forms 2 and 3 are told apart only by their words. Codex 0.174.0 adds form 4, an API key's, project's or organization's spend limit (lines 10 to 15): codexErrorInfo == "apiKeySpendLimitExceeded", "projectSpendLimitExceeded" or "organizationSpendLimitExceeded" (0.165 sent these as "usageLimitExceeded"), never retried (willRetry false). Codex 0.179.0 adds form 5, a gateway spend limit (lines 16 and 17, recorded from the real 0.179.0 app server by `record-codex-gateway-limit.py`; 0.177.4 sent the same reply as "usageLimitExceeded"): codexErrorInfo == "gatewaySpendLimitExceeded", never retried (willRetry false).

Source:
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/rate_limits.rs#L181-L193
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/protocol.rs#L2516-L2525
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server-protocol/src/protocol/v2/account.rs#L704-L713
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L727-L834
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L727-L834
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/api_bridge.rs#L224-L245
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/sse/responses_error.rs#L26-L103
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L101-L231
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L497-L537
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L418-L470
- https://github.com/openai/codex/blob/2d42293d1d32079068f1e4ed8aa70fdbf146ec01/codex-rs/codex-api/src/error.rs#L123-L131 (0.174: the `api_key_spend_limit_exceeded`, `project_spend_limit_exceeded` and `organization_spend_limit_exceeded` error codes become `SpendLimitExceeded` with their scope)
- https://github.com/openai/codex/blob/2d42293d1d32079068f1e4ed8aa70fdbf146ec01/codex-rs/codex-api/src/api_bridge.rs#L64-L66 (0.174: `SpendLimitExceeded` becomes `APISpendLimitExceeded`)
- https://github.com/openai/codex/blob/2d42293d1d32079068f1e4ed8aa70fdbf146ec01/codex-rs/codex-api/src/api_bridge.rs#L262-L275 (0.174: the project and organization spend limits are no longer among the `QuotaExceeded` codes)
- https://github.com/openai/codex/blob/2d42293d1d32079068f1e4ed8aa70fdbf146ec01/codex-rs/protocol/src/error.rs#L233-L238 (0.174: the message, `Your API key|project|organization has reached its spend limit.`)
- https://github.com/openai/codex/blob/2d42293d1d32079068f1e4ed8aa70fdbf146ec01/codex-rs/protocol/src/error.rs#L492-L537 (0.174: never retried)
- https://github.com/openai/codex/blob/2d42293d1d32079068f1e4ed8aa70fdbf146ec01/codex-rs/protocol/src/error.rs#L587-L607 (0.174: `to_codex_protocol_error` gives each scope its own value)
- https://github.com/openai/codex/blob/2d42293d1d32079068f1e4ed8aa70fdbf146ec01/codex-rs/protocol/src/error.rs#L645-L661 (0.174: the ErrorEvent's message is the error's own text)
- https://github.com/openai/codex/blob/2d42293d1d32079068f1e4ed8aa70fdbf146ec01/codex-rs/app-server-protocol/src/protocol/v2/shared.rs#L76-L94 (0.174: `CodexErrorInfo`)
- https://github.com/openai/codex/blob/2d42293d1d32079068f1e4ed8aa70fdbf146ec01/codex-rs/app-server-protocol/src/protocol/v2/thread_data.rs#L463-L473 (0.174: `TurnError::from(ErrorEvent)`, `additionalDetails` null)
- https://github.com/openai/codex/blob/2d42293d1d32079068f1e4ed8aa70fdbf146ec01/codex-rs/app-server/src/bespoke_event_handling.rs#L1032-L1050 (0.174: the error event becomes the error notification)
- https://github.com/openai/codex/blob/2d42293d1d32079068f1e4ed8aa70fdbf146ec01/codex-rs/app-server/src/bespoke_event_handling.rs#L1649-L1665 (0.174: `willRetry` false)

## `codex-app-server/throttle.jsonl` — rate-limit throttle (transient 429)

Typed signal: While Codex retries: willRetry == true. Final: codexErrorInfo == "rateLimitExceeded", or the object {"responseTooManyFailedAttempts":{"httpStatusCode":429}}. Neither is "usageLimitExceeded".

Source:
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/api_bridge.rs#L224-L245
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L697-L715
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/sse/responses_error.rs#L26-L103
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/api_bridge.rs#L114-L130
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L101-L231
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L418-L470
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L418-L470
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/sse/responses_error.rs#L105-L143
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/async-utils/src/backoff.rs#L7-L17
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/model-provider-info/src/lib.rs#L68-L70
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/core/src/session/turn.rs#L1759
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/core/src/responses_retry.rs#L87-L90
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/core/src/responses_retry.rs#L169-L175
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/model-provider-info/src/lib.rs#L459-L465
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/core/src/responses_retry.rs#L141-L167
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/core/src/session/mod.rs#L5474-L5490
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server/src/bespoke_event_handling.rs#L1069-L1086
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L497-L537
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server-protocol/src/protocol/v2/shared.rs#L73-L129

## `codex-app-server/overloaded.jsonl` — overloaded (503; Codex has no 529)

Typed signal: codexErrorInfo == "serverOverloaded", or {"httpConnectionFailed":{"httpStatusCode":503}}; while retrying, willRetry == true with the status in responseStreamDisconnected.httpStatusCode.

Source:
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/api_bridge.rs#L114-L130
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/sse/responses_error.rs#L26-L103
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L101-L231
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L418-L470
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/api_bridge.rs#L22-L50
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-client/src/retry.rs#L22-L41
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-client/src/retry.rs#L84-L118
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/model-provider-info/src/lib.rs#L459-L465
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/api_bridge.rs#L246-L260
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L497-L537
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L557-L568
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/core/src/session/mod.rs#L5474-L5490

## `codex-app-server/signed_out.jsonl` — sign-in expired or signed out

Typed signal: codexErrorInfo == "unauthorized", or httpStatusCode == 401 inside httpConnectionFailed / responseStreamConnectionFailed / responseTooManyFailedAttempts. Proactive: account/read → account == null with requiresOpenaiAuth == true; the account/updated notification carries authMode (null when signed out).

Source:
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/core/src/client.rs#L2816-L2979
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/core/src/client.rs#L2816-L2979
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/login/src/auth/manager.rs#L217-L222
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/api_bridge.rs#L246-L260
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L418-L470
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L497-L537
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L557-L568
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/core/src/responses_retry.rs#L120-L139
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server-protocol/src/protocol/v2/account.rs#L560-L568
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server/src/request_processors/account_processor/workspace_routing.rs#L248-L279
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server-protocol/src/protocol/v2/account.rs#L591-L597
- fixtures/recorded-accounts/personal-chatgpt/codex/signed-out.jsonl line 3 (recorded live with Codex 0.162.1 (the fixture README says so); a retry notice)
- fixtures/recorded-accounts/personal-chatgpt/codex/signed-out.jsonl line 14 (recorded live; the terminal line)

## `codex-app-server/offline.jsonl` — network down, DNS failure, timeout

Typed signal: While retrying: willRetry == true and responseStreamDisconnected.httpStatusCode == null (no HTTP answer). A turn that waits for the network never ends by itself. The final error after a dropped stream or a timeout is codexErrorInfo "other": no typed kind.

Source:
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/endpoint/responses_websocket.rs#L592-L619
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/http-client/src/transport.rs#L120-L131
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/api_bridge.rs#L262-L275
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-client/src/retry.rs#L22-L41
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/core/src/responses_retry.rs#L93-L118
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/core/src/responses_retry.rs#L93-L118
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/core/src/responses_retry.rs#L23-L24
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/features/src/lib.rs#L1487-L1492
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/core/src/responses_retry.rs#L120-L139
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/core/src/responses_retry.rs#L141-L167
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/core/src/session/mod.rs#L5474-L5490
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L101-L231
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L418-L470
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L497-L537
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server-protocol/src/protocol/v2/shared.rs#L122-L136

## `codex-app-server/context_too_long.jsonl` — context too long

Typed signal: codexErrorInfo == "contextWindowExceeded".

Source:
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/sse/responses_error.rs#L26-L103
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L101-L231
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/core/src/session/turn.rs#L1822-L1835
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L418-L470
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/protocol.rs#L1973-L2016

## `codex-app-server/model_not_on_plan.jsonl` — model not available on the plan

Typed signal: codexErrorInfo == "modelNotFound" only when the server uses the code model_not_found. A 400 with any other body is codexErrorInfo "other".

Source:
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/error.rs#L70-L94
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/api_bridge.rs#L154-L188
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L497-L537
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L418-L470

## `codex-app-server/server_error.jsonl` — server 500s

Typed signal: codexErrorInfo == "internalServerError", or httpConnectionFailed.httpStatusCode >= 500. An unnamed failure inside the stream ends as "other".

Source:
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/api_bridge.rs#L189-L190
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L101-L231
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-client/src/retry.rs#L22-L41
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L418-L470
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L497-L537
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L497-L537
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/protocol/src/error.rs#L557-L568
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/sse/responses_error.rs#L26-L103

## `claude/plan_usage_limit.jsonl` — plan usage limit (5-hour session or weekly window)

Typed signal: assistant line: api_error == "usage_limit_reached" (with error == "rate_limit", is_api_error_message == true, api_error_status == 429); the reset and the window are api_error_params.rate_limit_info.resetsAt (epoch seconds) and .rateLimitType. The result line repeats api_error and api_error_status with is_error true. rate_limit_event carries rate_limit_info.status == "rejected" with the same resetsAt.

Source:
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228145546, function cVo (API error -> assistant error message), HTTP 429 branch
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219448478, SDK message schema, description of the assistant message field api_error (The description goes on to say that a plan limit (session, weekly, per-model) or a spend cap on usage credits carries this value, that api_error_params.rate_limit_info says which and when it resets, and that other refusals sharing error rate_limit (org policy off, temporary server throttle, capacity switch-off, entitlement refusal, 429 on an API key or third-party cloud) never carry it. Paraphrased, not quoted.)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219444201, SDK message schema, description of api_error (The schema itself says the typed kind is what a consumer should key on and that the text is a fallback that may change.)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219452678, SDK message schema, description of api_error_params.rate_limit_info (rate_limit_info on the refusal is that refusal's own record (status rejected, rateLimitType, resetsAt, overage fields) and is never updated.)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 224755074, function Vzs (limit read from the 429's own headers)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 221954289, header name constants
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228144054, function W7 (wrapper that stamps the HTTP status on the error message)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219923159, function fcr (HTTP status of an API error)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 234880360, function dn (wire fields added to an assistant frame in stream-json)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 235976118, session engine turn loop (latches the last assistant frame's API error for the result)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 235984071, session engine, construction of the result frame
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 235984222, session engine, construction of the result frame
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219328209, enum of result.terminal_reason
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 255950627, print-mode runner, process exit code
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 229157172, function zur (should this API error be retried)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 229157262, function hfn (a 429 that carries no subscription limit headers)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 221954552, function iZn (does a 429 carry the subscription limit headers)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 220679856, function kt (signed in with a claude.ai subscription)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 220683619, function Xse
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219455570, SDK message schema, rate_limit_event
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219415627, SDK message schema, rate_limit_info
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 229310590, request error path (updates the limit status from the failed response, which emits rate_limit_event)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 234885125, function RPs
- fixtures/recorded-accounts/personal-claude/claude/limit.jsonl line 2 (not a recording: built from source by the repo)
- fixtures/recorded-accounts/personal-claude/claude/limit.jsonl line 3 (not a recording: built from source by the repo)

## `claude/spend_cap_or_credits.jsonl` — spend cap or credits depleted

Typed signal: (1) api_error == "usage_limit_reached"; rate_limit_info says whose cap. (2) api_error == "model_requires_usage_credits" or "long_context_credits_required" (never usage_limit_reached). (3) error == "billing_error".

Source:
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219448478, SDK message schema, description of the assistant message field api_error (The description goes on to say that a plan limit (session, weekly, per-model) or a spend cap on usage credits carries this value, that api_error_params.rate_limit_info says which and when it resets, and that other refusals sharing error rate_limit (org policy off, temporary server throttle, capacity switch-off, entitlement refusal, 429 on an API key or third-party cloud) never carry it. Paraphrased, not quoted.)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228146180, function cVo, 429 on a model that runs on usage credits
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228146756, function cVo, 429 for 1M context without credits
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228151168, function cVo, API-key credit balance
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228125111, constant dKn
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 229157333, function Kur (spend-cap reasons that are never retried)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 224755074, function Vzs (limit read from the 429's own headers)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219387923, SDK message schema, enum of the assistant message field error (also used by api_retry.error)

## `claude/throttle.jsonl` — rate-limit throttle (transient 429)

Typed signal: While Claude Code retries: system/api_retry with error_status 429 and error "rate_limit". Final: error == "rate_limit" with api_error absent. The absence of api_error is what separates it from the account's limit.

Source:
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 229157172, function zur (should this API error be retried)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 229157262, function hfn (a 429 that carries no subscription limit headers)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 221954552, function iZn (does a 429 carry the subscription limit headers)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 229158054, function u8e (default number of retries)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 229135649, constants of the retry loop (hur = default retries, XXe = cap for CLAUDE_CODE_MAX_RETRIES, uZ = consecutive 529s)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219920167, function g$ (retry delay: base 500 ms, cap 32 s, jitter ratio 0.25, at least retry-after)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 229150084, function cve, a retry delay above the allowed wait ends the request
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 229151668, function cve (the API retry loop)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 235979809, session engine (turns the internal retry notice into the wire frame)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219548154, SDK message schema, system/api_retry
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228165366, function mKn (value of api_retry.error)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 255586957, function ZR (which system frames are passed to the output stream)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228147257, function cVo, 429 that is not a usage limit
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228130297, constant Z2o
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219448478, SDK message schema, description of the assistant message field api_error (The description goes on to say that a plan limit (session, weekly, per-model) or a spend cap on usage credits carries this value, that api_error_params.rate_limit_info says which and when it resets, and that other refusals sharing error rate_limit (org policy off, temporary server throttle, capacity switch-off, entitlement refusal, 429 on an API key or third-party cloud) never carry it. Paraphrased, not quoted.)

## `claude/overloaded.jsonl` — overloaded (529, 503)

Typed signal: While retrying: api_retry with error "overloaded" and error_status 529. Final: error == "server_error" with api_error_status 529 (or 503).

Source:
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228165366, function mKn (value of api_retry.error)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 229146290, function cve, after uZ consecutive 529s
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228129994, constant Q_e
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228157597, function cVo, repeated 529
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228157750, function cVo, HTTP >= 500
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228157887, function cVo, HTTP >= 500
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 229135649, constants of the retry loop (hur = default retries, XXe = cap for CLAUDE_CODE_MAX_RETRIES, uZ = consecutive 529s)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228144054, function W7 (wrapper that stamps the HTTP status on the error message)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219923159, function fcr (HTTP status of an API error)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 229157172, function zur (should this API error be retried)

## `claude/signed_out.jsonl` — sign-in expired or signed out

Typed signal: assistant line: error == "authentication_failed" or "oauth_org_not_allowed" (api_error_status 401/403 when a request was made). init line: apiKeySource. Proactive: `claude auth status --json` → loggedIn, exit code 0 or 1 (it reads the stored credential only; it does not ask the server).

Source:
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228152290, function cVo, no usable credential
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228127587, constant Ran (the text Q3t() returns outside the desktop host)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228152395, function cVo, OAuth session could not be refreshed
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228153330, function cVo, revoked token and organisation not allowed
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228131004, function tVo, print-mode text
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228156795, function cVo, any other 401/403
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 217080505, function _e (true in -p print mode)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 229156544, function zur, 401 with an OAuth login is retried after a token refresh
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 229139658, function cve, giving up when the refresh produced no new token
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219387923, SDK message schema, enum of the assistant message field error (also used by api_retry.error)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 246015720, claude auth status (JSON output)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 246016323, claude auth status (exit code)
- fixtures/recorded-accounts/personal-claude/claude/signed-out.jsonl line 2 (recorded live with Claude Code 2.1.311)

## `claude/offline.jsonl` — network down, DNS failure, timeout

Typed signal: While retrying: api_retry with error_status == null. Final: error == "server_error" (or "unknown") with api_error_status absent on the assistant line and null on the result: an API error that had no HTTP answer.

Source:
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 229156877, function zur, connection errors (Fu = the SDK's APIConnectionError)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219548849, SDK message schema, description of system/api_retry
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219548154, SDK message schema, system/api_retry
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228165366, function mKn (value of api_retry.error)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228159465, function cVo, connection lost
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228159240, function cVo, APIConnectionError branch and the generic API error after it
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228144665, function cVo, timeout
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228130366, constant vht
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219923159, function fcr (HTTP status of an API error)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228144054, function W7 (wrapper that stamps the HTTP status on the error message)

## `claude/context_too_long.jsonl` — context too long

Typed signal: result.terminal_reason == "prompt_too_long" or "blocking_limit". The assistant line has only error == "invalid_request", which other bad requests share.

Source:
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228147440, function cVo, prompt too long
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228123141, constant YB
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219328209, enum of result.terminal_reason
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219387923, SDK message schema, enum of the assistant message field error (also used by api_retry.error)

## `claude/model_not_on_plan.jsonl` — model not available on the plan

Typed signal: error == "model_not_found" for a 404. The Opus-on-Pro refusal is error "invalid_request" with no typed kind of its own.

Source:
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228157461, function cVo, HTTP 404
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228150922, function cVo, invalid model name for a Pro subscriber (error invalid_request)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219387923, SDK message schema, enum of the assistant message field error (also used by api_retry.error)

## `claude/server_error.jsonl` — server 500s

Typed signal: While retrying: api_retry with error "server_error" and the status. Final: error == "server_error" with api_error_status >= 500.

Source:
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 229157172, function zur (should this API error be retried)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228165366, function mKn (value of api_retry.error)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228157750, function cVo, HTTP >= 500
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228157887, function cVo, HTTP >= 500
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 228144054, function W7 (wrapper that stamps the HTTP status on the error message)

## `codex-app-server/usage_meter.jsonl` — out of band: usage meter during normal turns

Typed signal: account/rateLimits/updated (sparse, after each response) and account/rateLimits/read (Codex's own GET of the ChatGPT backend's /wham/usage). ordinaryUsageAllowed is the backend's own yes or no for the plan's included usage; null means unavailable. The protocol's own comment says not to infer recovery from percentages or reset times.

Source:
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/sse/responses.rs#L44-L80
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/endpoint/responses_websocket.rs#L857-L862
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-api/src/rate_limits.rs#L135-L169
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/core/src/session/turn.rs#L3181-L3186
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server/src/bespoke_event_handling.rs#L1639-L1665
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server-protocol/src/protocol/v2/account.rs#L655-L683
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server-protocol/src/protocol/v2/account.rs#L755-L764
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server-protocol/src/protocol/v2/account.rs#L776-L783
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server-protocol/src/protocol/common.rs#L2043-L2045
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server-protocol/src/protocol/common.rs#L1360
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server-protocol/src/protocol/v2/account.rs#L334-L351
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server/src/request_processors/account_processor.rs#L1150-L1257
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/app-server/src/request_processors/account_processor.rs#L1150-L1257
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/backend-client/src/client/rate_limit_resets.rs#L34-L67
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/backend-client/src/client/rate_limit_resets.rs#L126-L127
- https://github.com/openai/codex/blob/720fec862a608ae1e5878d1eecb04fb93192e93c/codex-rs/codex-backend-openapi-models/src/models/rate_limit_status_details.rs#L16-L35

## `claude/usage_meter.jsonl` — out of band: usage meter during normal turns

Typed signal: rate_limit_event whenever the reading changes: rate_limit_info.status (allowed, allowed_warning, rejected), resetsAt, rateLimitType, unifiedWindows.<five_hour|seven_day|seven_day_overage_included>.{utilization, resetsAt, status}. On request, the get_usage control request (Claude Code's own read of /api/oauth/usage with its own sign-in; marked experimental in the bundle).

Source:
- fixtures/recorded-accounts/personal-claude/claude/turn-1.jsonl line 3 (recorded live: the meter Claude Code prints during a normal turn)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219455570, SDK message schema, rate_limit_event
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219415627, SDK message schema, rate_limit_info
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219415877, SDK message schema, rate_limit_info.unifiedWindows (keys five_hour, seven_day, seven_day_overage_included)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219417160, SDK message schema, description of unifiedWindows
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 224755824, per-window header suffixes
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 224756182, function Qt (per-window utilization and reset headers)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219700045, SDK control request schema, get_usage
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219700380, SDK control request schema, description of get_usage
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 255298969, headless control-request handler for get_usage
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 255311155, headless control-request handler table
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 241266005, function N1n (builds the get_usage answer)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 219702987, SDK control response schema for get_usage (each window: utilization 0-100 and resets_at as ISO 8601; also subscription_type and rate_limits_available)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 245003342, SDK client method for get_usage (the name is the stability warning)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 224743568, fetchUtilization (the usage endpoint the CLI reads with its own login)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 224768791, probeQuotaStatus (skipped in print mode)
- npm @anthropic-ai/claude-code-darwin-arm64@2.1.311, tarball integrity sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==, file package/claude (bundled JS text), byte offset 224757247, function Je (the interactive quota probe: a one-token messages request whose headers are read)
