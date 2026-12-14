# Codex: a skill use is a read of its SKILL.md

`command-item.json` is the `commandExecution` item of an `item/completed` notification, as the
installed Codex app server (`codex-cli 0.162.1`) sent it, with the probe's folder replaced by
`/probe`. No account and no paid turn: `mock.js` is a localhost Responses API mock whose first
reply asks Codex to `cat` a SKILL.md, and `probe.py` runs one turn in a throwaway `CODEX_HOME`.
Rerun: `PORT=<port> LOG=<file> SKILL_FILE=<SKILL.md> node mock.js & python3 -I probe.py <codex> <empty home> <port>`.

Codex parses the command itself: `commandActions` holds `{"type":"read","path":…}` with the
absolute path. The pinned Codex 0.177.4 schema has the same `ReadCommandAction`
(`../codex-instructions/schema-0.177.4`). Overseer counts a read of a SKILL.md it serves as one use.

`compound-read-item.json` is the same item from a live Codex 0.174.0 turn (`gpt-6-luna`, low)
through a dev Overseer, home folders replaced by `/probe`. The model printed the served SKILL.md
inside one compound command, so Codex reports `{"type":"unknown"}` and exit 1. Overseer counts it
when the command names a SKILL.md and the output holds that skill's `name:` line.
