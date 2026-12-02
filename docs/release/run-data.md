# What the daemon keeps of a run (AC-336)

| Data | Where | Kept |
| --- | --- | --- |
| Task words and title, each turn's prompt | `tasks`, `turns`, `runs.title` in `overseer.sqlite` | until the run is deleted |
| The conversation (messages, tool calls, output as parsed) | `events` | until the run is deleted |
| Raw process output | `runs/<run>/p<n>/output-*.log` | 14 days after the run ends (`RAW_RETENTION_MS`), pruned at daemon start |
| Launch file: program, arguments, environment, first prompt | `runs/<run>/p<n>/launch.json` | 14 days after the run ends, pruned at daemon start |
| Attachments | `runs/<run>/attachments` | until the run is deleted |

## Commands

- `overseerd run-data preview RUN` shows what deleting the run and its child runs removes.
- `overseerd run-data delete RUN --yes` deletes one finished run tree: its events, prompts, titles,
  launch inputs and folders. The run's row stays, titled "Deleted run", so records that point at
  it stay consistent. Freed database pages are overwritten (`secure_delete`) and the WAL is
  checkpointed, so no copy is left on disk. An active run is refused.
- `overseerd run-data export` prints counts and versions for a bug report: runs by status,
  harness versions, event kinds, SQLite version and a quick integrity check. It contains no
  prompt, output, title, path, account or email.
- `overseerd run-data prune` applies the raw-output retention now.

They act on `OVERSEER_HOME` (a dev instance) or the standard data folder. Whole-store removal
stays `overseerd data-removal`.
