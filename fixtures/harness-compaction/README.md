# Harness compaction events (typed only)

What each pinned harness sends when it compacts a conversation, as Overseer reads it: one file per
case, the lines as the harness writes them on the transport Overseer uses. Overseer shows each as
one "Conversation compacted" Notice card in that agent's chat (use each tool's
own compaction, and show it only when the tool itself reports it).

`cases.json` names each file, whether it was recorded, and the reading Overseer takes from it
(`trigger`, `pre_tokens`, `post_tokens`: only the fields the harness reports).
`daemon/src/adapters.rs` `every_compaction_fixture_is_read_from_its_typed_fields` reads every
line of each file and finds exactly one compaction; `daemon/tests/notices.rs`
`a_recorded_codex_compaction_is_one_context_event` and `test/ui/scenario-standalone-compaction-notice.js`
replay the recorded Codex compaction turn through the daemon (`fixtures/fake-harness/replay.js`).

## Recorded

Codex and OpenCode were recorded live, one manual compaction each on a two-message conversation
("Reply with the single word OK.", then the harness's own manual-compact entry point), and turned
into these files by `python3 fixtures/harness-compaction/record.py <captures>`: every line the
harness wrote, in order, with the rules of `fixtures/recorded-accounts/record.py` (emails, paths,
ray ids and session or thread ids replaced), except that each UUID or prefixed id gets a placeholder
of its own, so the replay still tells them apart. Times are kept.

### `codex-app-server/manual.jsonl` — Codex compacted the thread

The pinned Codex 0.165.0-alpha.1.2 (`@openai/codex` darwin-arm64, integrity as in
`daemon/harness-pins.json`), `codex app-server` over stdio with `CODEX_HOME` a temp folder holding
only a link to this Mac's ChatGPT sign-in; the daemon's own requests (`initialize`, `thread/start`
read-only and never asking, one turn on gpt-6-luna at effort `low`), then `thread/compact/start`
(openai/codex `rust-v0.165.0-alpha.1.2`, commit `720fec862a608ae1e5878d1eecb04fb93192e93c`:
`codex-rs/app-server-protocol/src/protocol/common.rs` lines 753-757, the request;
`codex-rs/app-server-protocol/src/protocol/v2/thread.rs` lines 1185-1192, its params, the thread id
only; `codex-rs/app-server/src/request_processors/thread_processor.rs` lines 2523-2540, which
submits the core `Op::Compact`). Two paid turns. The compaction is an item, started and completed,
with only its id: no trigger and no token counts.

```
{"method":"item/started","params":{"item":{"type":"contextCompaction","id":"00000000-0000-4000-8000-000000000007"},"threadId":"{{SESSION}}","turnId":"00000000-0000-4000-8000-000000000006","startedAtMs":1796003682422},"emittedAtMs":1796003682422}
{"method":"item/completed","params":{"item":{"type":"contextCompaction","id":"00000000-0000-4000-8000-000000000007"},"threadId":"{{SESSION}}","turnId":"00000000-0000-4000-8000-000000000006","completedAtMs":1796003683634},"emittedAtMs":1796003683635}
```

`codex exec --json` drops this item (`codex-rs/exec/src/event_processor_with_jsonl_output.rs` line
323): only the app server reports it.

### `opencode-serve/manual.jsonl` — OpenCode compacted the session

OpenCode 1.15.13 (`opencode serve`, its `/event` stream, one bus payload per line as the bridge
reads them), on a local model through Ollama (`qwen3:4b-instruct-2507-q4_K_M`, free), with its
config, data, cache and state in temp folders; one prompt, then `POST /session/:id/summarize`
(anomalyco/opencode commit `385cb694419f98103af0e8fc6187ddcbcbb6eecb`:
`packages/opencode/src/server/routes/instance/httpapi/groups/session.ts` line 91 and lines 300-312,
the route; lines 62-66, its payload with `auto` optional;
`packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts` lines 270-290, the
compaction it creates with `auto: ctx.payload.auto ?? false`). The compaction starts as a
`compaction` part, whose `auto` says whether OpenCode started it, and the session says
`session.compacted` once it is done. No token counts.

```
{"id":"evt_redacted42","type":"message.part.updated","properties":{"sessionID":"{{SESSION}}","part":{"id":"prt_redacted43","messageID":"msg_redacted41","sessionID":"{{SESSION}}","type":"compaction","auto":false},"time":1796003758624}}
{"id":"evt_redacted143","type":"session.compacted","properties":{"sessionID":"{{SESSION}}"}}
```

`opencode run --format json` writes none of these (`packages/opencode/src/cli/cmd/run.ts` lines
655-724 emit only tool, step, text, reasoning and error lines): only `opencode serve` reports it.

## Not recorded yet: Claude Code (`claude/auto.jsonl`, `claude/manual.jsonl`, from source)

Claude Code's manual compaction is `/compact` sent as a user message: in Claude Code 2.1.311 (npm
`@anthropic-ai/claude-code-darwin-arm64@2.1.311`, file `package/claude`, byte-identical to the
installed binary) the command is a local one that runs without a terminal (byte offset 227347702:
`{type:"local",name:"compact",...,supportsNonInteractive:!0,...}`), and `-p` keeps exactly such
commands (227524983 and 227525037). The recording was tried once with the daemon's
own flags (`-p --output-format stream-json --input-format stream-json --verbose
--permission-prompt-tool stdio --model haiku --effort low`), and the Mac's default Claude login
read as signed out from the recording session (`claude auth status`: not logged in), so its first
turn ended "Failed to authenticate" and `/compact` answered "Not enough messages to compact" at no
cost. Nothing was signed in or out. Until it is recorded, these two lines are built from the pinned
source, as follows, and the shape of what Claude Code really sends (whether `post_tokens` is among
it) is unproven:


Claude Code 2.1.311, `-p --output-format stream-json`, npm `@anthropic-ai/claude-code-darwin-arm64@2.1.311`,
tarball integrity `sha512-PHxqWpXJ7ED6ZD+2xNiTfiPoK9Aq5siPMhZ2lLHwA1HB10XluHP4dSJ6YSA24Hb4cD/P3nTlhFMauk2VPdMMNA==`,
file `package/claude` (bundled JS text, byte offsets):

- 219534571: the SDK message schema `compact_boundary`: `compact_metadata` with `trigger` (`manual` or
  `auto`), `pre_tokens`, and optional `post_tokens`, `duration_ms` and internal fields.
- 228950180: the full compaction builds the boundary (`yK`, 231508016) with trigger `auto` or
  `manual`, the tokens before and the last message's uuid; 228950657 sets `postTokens` and
  `durationMs` on it, and `bq` (228088913) its running `cumulativeDroppedTokens`.
- 234875622: `ltn`, the boundary's metadata as the stream writes it, in this order: `trigger`,
  `pre_tokens`, then `post_tokens`, `cumulative_dropped_tokens`, `duration_ms` (and the internal
  fields) only when set.
- 235978217: the stream line itself, `{type, subtype, uuid, compact_metadata, logical_parent_uuid}`,
  to which the stream's writer `D` (235970377) adds `session_id`.

The same message is typed in the Agent SDK built for this version (`@anthropic-ai/claude-agent-sdk@0.3.311`,
`claudeCodeVersion` 2.1.311): `sdk.d.ts` lines 3844-3879 (`SDKCompactBoundaryMessage`).

