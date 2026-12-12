# Codex: a skill use is a read of its SKILL.md

`command-item.json` is the `commandExecution` item of an `item/completed` notification, as the
installed Codex app server (`codex-cli 0.162.1`) sent it, with the probe's folder replaced by
`/probe`. No account and no paid turn: `mock.js` is a localhost Responses API mock whose first
reply asks Codex to `cat` a SKILL.md, and `probe.py` runs one turn in a throwaway `CODEX_HOME`.
Rerun: `PORT=<port> LOG=<file> SKILL_FILE=<SKILL.md> node mock.js & python3 -I probe.py <codex> <empty home> <port>`.

Codex parses the command itself: `commandActions` holds `{"type":"read","path":…}` with the
absolute path. The pinned Codex 0.174.0 schema has the same `ReadCommandAction`
(`../codex-instructions/schema-0.174.0`). Overseer counts a read of a SKILL.md it serves as one use.
