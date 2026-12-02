# Continuity fixtures (synthetic)

Transcripts replayed through `fixtures/fake-harness/replay.js` for the Continuity tests (Gate L).
They are **synthetic**: Codex app-server notifications (rust-v0.165.0-alpha.1.2) as the pinned source
builds them for each failure, typed by `codexErrorInfo` (fixtures/harness-errors/README.md cites the
source of each shape); `$THREAD` and `$TURN` are the replayed turn's own ids. They never count as live
evidence.

| File | What it is |
| --- | --- |
| `codex-network-error.jsonl` | A turn that fails because the provider's host cannot be found (a connection error) |
| `codex-outage.jsonl` | A turn that fails because the provider answers 503 |
| `codex-rate-limit.jsonl` | A turn that fails on 429 (an account state, never a connection state) |
| `codex-usage-limit.jsonl` | A turn that fails on the usage limit (an account state) |
