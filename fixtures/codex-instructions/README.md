# Codex developer instructions (Mods text)

How Overseer gives Codex a turn's Mods text without putting it in the message, and the evidence
for each choice. Recorded from the pinned Codex, `codex-cli 0.165.0-alpha.1.2`
(`daemon/harness-pins/codex-darwin-arm64.pnpm-lock.yaml`), with no account and no paid turns.

- `schema-0.165.0-alpha.1.2/`: four files exactly as `codex app-server generate-json-schema`
  wrote them (stable schema, no `--experimental`). `ThreadStartParams` and `ThreadResumeParams`
  have `developerInstructions`; `TurnStartParams` has no instructions field;
  `ThreadInjectItemsParams` appends raw Responses API items to the thread's model-visible history.
- `probe.py` and `mock-responses.js`: the probe. The pinned app server runs against a localhost
  Responses API mock in a throwaway `CODEX_HOME`. Rerun:
  `LOG=<home>/requests.jsonl PORT=<port> node mock-responses.js & python3 -I probe.py <codex> <home> <port> <out>`.
- `rpc.jsonl`: every JSON-RPC request the probe sent, as sent (the home folder replaced by `$CODEX_HOME`).
- `model-requests.json`: what Codex sent the model for each turn, by role and marker.

What the recording shows:

1. `thread/start` `developerInstructions` reaches the model as a `developer` message, never as
   user text (turn 1).
2. `thread/resume` `developerInstructions` does not change what the model gets: the resumed
   thread keeps the start's text, also after a new server process (turn 2 has `MARK-START` and
   no `MARK-RESUME`).
3. `thread/inject_items` with a `developer` message item reaches the model as a developer message
   ahead of the next turn's user text, and stays in the thread's history (turn 3).

So Overseer sends a new thread's Mods text as `developerInstructions` on `thread/start`, and on a
resumed thread sends the turn's Mods text through `thread/inject_items` when it differs from
what the run's last turn delivered.
