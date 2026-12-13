# Antigravity: a skill use is a read of its SKILL.md

`updates.jsonl` is the `session/update` stream of one real `agy acp` turn (agy 1.5.25,
`gemini-4-hydrogen-low`), recorded by `record.py` (`python3 -I record.py <agy> <out dir>`, one paid turn). Only the turn's own
updates are kept (the command list and options are dropped), and the probe folder is `/probe`.

The skill was served the way Overseer serves it: a folder whose `.agents/skills/<name>/SKILL.md`
holds the skill, given to `session/new` as `additionalDirectories`. agy listed it as a command
without a turn, then read it with `read_file` (kind `read`, `rawInput.Path`). Overseer counts a
completed read of a SKILL.md it serves as one use.
