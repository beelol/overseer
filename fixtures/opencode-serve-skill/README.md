# OpenCode server: a skill use is its skill tool

`skill-events.jsonl` is the `message.part.updated` stream of the `skill` tool from a real
`opencode serve` (OpenCode 1.19.6), the path local models take. No model and no account:
`record.py` runs the server in a throwaway profile against `../mock-openai/server.js`, whose
`useskill <name>` reply calls the skill tool, with the skill served through
`OPENCODE_CONFIG_CONTENT`'s `skills.paths` as Overseer serves it. The probe folder is `/probe`.
Rerun: `python3 -I record.py <opencode> <mock server.js> <out dir>`.

The completed part carries the folder (`metadata.dir`) and the text it served (`output`).
